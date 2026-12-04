import { forwardProcessing, processingOrigin } from './processing-proxy.mjs'
// The hosted gateway verifies browser sessions before using private storage or Render.
import { Buffer } from 'node:buffer'
import { uuidPattern } from './tenant-authority.mjs'
import { createSupabaseStore } from './supabase-store.mjs'
import { problem } from '../../shared/problems.mjs'

const json = (data,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
async function readBytes(request,max) {
  if (Number(request.headers.get('content-length'))>max) throw problem(413,'This file is too large. Upload a file of 4 MB or smaller.')
  const chunks=[]; let size=0
  for await(const chunk of request.body || []) {
    size+=chunk.length
    if(size>max) throw problem(413,'This upload is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks,size)
}
async function body(request) {
  if(!request.headers.get('content-type')?.startsWith('application/json')) throw problem(400,'Send a JSON request.')
  try { const data=JSON.parse((await readBytes(request,32*1024)).toString('utf8'));if(!data||typeof data!=='object'||Array.isArray(data))throw problem(400,'Invalid request body.');return data } catch(error) { if(error.statusCode)throw error;throw problem(400,'Invalid request body.') }
}
function text(value,max) { if(typeof value!=='string'||!value.trim()||value.length>max)throw problem(400,'Check the required name and fields.');return value.trim() }
function uuid(value) { if(typeof value!=='string'||!uuidPattern.test(value))throw problem(400,'Invalid record identifier.');return value.toLowerCase() }
export function createHostedApi({supabaseOrigin,publishableKey,fetchImpl=fetch,store,processorOrigin}={}) {
  const processor = processingOrigin(processorOrigin)
  store ||= createSupabaseStore({supabaseUrl:supabaseOrigin,publishableKey,fetchImpl})
  return async function hostedApi(request) {
    const path=new URL(request.url).pathname,method=request.method
    if(path==='/api/health'&&method==='GET')return json({status:'ok',storage:'supabase',processing:!!processor})
    try {
      const [scheme,token,extra]=(request.headers.get('authorization')||'').split(' ')
      if(scheme!=='Bearer'||!token||extra!==undefined||token.length>8192)throw problem(401,'Sign in to continue.')
      let user
      try {
        const response=await fetchImpl(new URL('/auth/v1/user',supabaseOrigin),{headers:{apikey:publishableKey,Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(5000)})
        if(response.status===401||response.status===403)throw problem(401,'Your session is invalid or expired.')
        if(!response.ok)throw Object.assign(new Error('Identity unavailable'),{providerStatus:response.status})
        user=await response.json()
      } catch(error) { if(error.statusCode)throw error;console.warn('Identity lookup unavailable',{name:error.name,providerStatus:error.providerStatus,illegalInvocation:!!error.message?.includes('Illegal invocation')});throw problem(503,'Authentication is temporarily unavailable.') }
      if(!user||user.is_anonymous||user.aud!=='authenticated'||!uuidPattern.test(user.id)||!user.email_confirmed_at||typeof user.email!=='string'||!user.email)throw problem(403,'A verified account is required.')
      if(path==='/api/auth/sign-out'&&method==='POST') {
        await store.endSession(token)
        return new Response(null,{status:204})
      }
      let tenantId
      try { tenantId=await store.personalWorkspace(token) }
      catch(error) { if(error.statusCode===403) throw problem(401,'Your session has ended. Sign in again.');throw error }
      const identity={subject:user.id,accessToken:token,email:user.email.toLowerCase(),tenantId}
      if(path==='/api/auth/session'&&method==='GET') {
        const name=typeof user.user_metadata?.full_name==='string'&&user.user_metadata.full_name.trim()
        return json({id:user.id,name:name||user.email,email:identity.email})
      }
      const db=store.forRequest(identity)
      if(['/api/docx/generate','/api/pdf/convert','/api/templates'].includes(path)&&method==='POST') {
        if(!processor)throw problem(501,'Document generation, template processing, and PDF conversion are not supported in this hosted version.')
        const payload=await readBytes(request,6*1024*1024)
        return forwardProcessing(new Request(request.url,{method:'POST',headers:{'Content-Type':'application/json'},body:payload}),identity,{origin:processor,fetchImpl})
      }
      if(path==='/api/jobs'&&method==='GET') {
        const offset=new URL(request.url).searchParams.get('offset')||'0'
        if(!/^(0|[1-9][0-9]{0,4})$/.test(offset))throw problem(400,'Invalid page offset.')
        const items=await db.listJobs(identity.tenantId,Number(offset))
        return json({items,nextOffset:items.length===50?Number(offset)+50:null})
      }
      if(path==='/api/files'&&method==='POST') {
        let name
        try{name=decodeURIComponent(request.headers.get('x-file-name')||'')}catch{throw problem(400,'Invalid filename.')}
        name=text(name,200)
        const bytes=await readBytes(request,4*1024*1024)
        const kind=/\.docx$/i.test(name)?'DOCX':/\.pdf$/i.test(name)?'PDF':null
        if(!kind||!(kind==='PDF'?bytes.subarray(0,5).equals(Buffer.from('%PDF-')):bytes.subarray(0,2).equals(Buffer.from('PK'))))throw problem(422,'Upload a DOCX or PDF file matching its filename.')
        return json(await db.uploadFile(name,kind,bytes),201)
      }
      if(path==='/api/templates'&&method==='GET')return json({items:await db.listTemplates(identity.tenantId)})
      const document=/^\/api\/(jobs|templates)\/([^/]+)(\/download)?$/.exec(path)
      if(document) {
        const [,type,rawId,download]=document,id=uuid(rawId)
        if(method==='DELETE'&&!download) {
            const removed=await (type==='jobs'?db.deleteJob(identity.tenantId,id):db.deleteTemplate(identity.tenantId,id))
          if(!removed)throw problem(404,'Document not found.')
          return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}})
        }
        if(method==='GET'&&download) {
          const file=await (type==='jobs'?db.artifact(identity.tenantId,id):db.template(identity.tenantId,id))
          if(!file)throw problem(404,'Document not found or not ready.')
          const filename=type==='jobs'?file.name:file.name+'.docx'
          return new Response(file.artifact||file.file,{headers:{'Content-Type':file.kind==='PDF'?'application/pdf':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'Content-Disposition':`attachment; filename="${filename.replace(/[^a-zA-Z0-9._ -]/g,'_')}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16))}`,
            'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
        }
        if(method==='GET'&&type==='jobs') {const record=await db.job(identity.tenantId,id);if(!record)throw problem(404,'Document not found.');return json(record)}
      }
      const share=/^\/api\/templates\/([^/]+)\/shares(?:\/([^/]+))?$/.exec(path)
      if(share) {
        const template=uuid(share[1])
        if(method==='GET'&&!share[2]) return json({items:await db.shares('list',{template})})
        if(method==='POST'&&!share[2]) {
          const email=text((await body(request)).email,254).toLowerCase()
          return json(await db.shares('invite',{template,email}),201)
        }
        if(method==='DELETE'&&share[2]) {
          await db.shares('revoke',{template,invitation:uuid(share[2])})
          return new Response(null,{status:204})
        }
      }
      if(path==='/api/template-invitations'&&method==='GET')return json({items:await db.shares('inbox')})
      const claim=/^\/api\/template-invitations\/([^/]+)\/accept$/.exec(path)
      if(claim&&method==='POST')return json(await db.acceptTemplate(uuid(claim[1])),201)
      throw problem(404,'This workspace operation is unavailable.')
    }catch(error){return json({message:error.publicMessage||'The workspace request could not be completed.'},error.statusCode||500)}
  }
}
