export const IMAGE_MODEL='gpt-image-2.6-flare';
// USD per token: text input $5, image input $8, image output $30 per 1M.
const TEXT_INPUT_USD=5/1e6,IMAGE_INPUT_USD=8/1e6,IMAGE_OUTPUT_USD=30/1e6;

// Route only direct image-making requests. Code/game work stays with Haiku.
export function imageIntent(content){
 const text=typeof content==='string'?content:Array.isArray(content)?content.filter(p=>p.type==='text').map(p=>p.text).join('\n'):'';
 if(text.includes('[첨부 HTML 파일:'))return null;
 const prompt=text.trim();
 if(!prompt||prompt.length>12000)return null;
 if(/(?:이미지|그림|사진)\s*(?:는|은|을|를)?\s*(?:만들지|생성하지|그리지|말고|없이)/i.test(prompt))return null;
 if(/(?:이미지|그림|사진).{0,12}(?:생성|만들|그리).{0,6}(?:기능|사이트|프로그램|코드|버튼)|(?:html|코드|게임|사이트|홈페이지|앱|프로그램)(?:을|를)?\s*(?:만들|제작|구현|수정|고쳐)/i.test(prompt))return null;
 const subject=/(?:이미지|그림|사진|일러스트|삽화|썸네일|아이콘|로고|스프라이트|배경화면|image|picture|illustration)/i;
 const action=/(?:만들|생성|그려|그리기|제작|그려줘|draw|generate|create)/i;
 if((subject.test(prompt)&&action.test(prompt))||/그려\s*(?:줘|주세요|줄래|봐)|\bdraw\b/i.test(prompt))return prompt;
 return null;
}

export function imageSize(prompt){
 const square='1024x1024',portrait='1024x1536',landscape='1536x1024';
 const ratio=prompt.match(/(?:^|[^\d])(16:9|9:16|4:3|3:4|3:2|2:3|1:1)(?:[^\d]|$)/);
 if(ratio){const [width,height]=ratio[1].split(':').map(Number);return width>height?landscape:width<height?portrait:square;}
 if(/정사각|square/i.test(prompt))return square;
 // An explicit direction wins over the kind of picture ("세로 배너", "가로 포스터").
 if(/세로|수직|portrait|vertical/i.test(prompt))return portrait;
 if(/가로(?!등|수)|와이드|landscape|\bwide\b/i.test(prompt))return landscape;
 if(/상세\s*페이지|포스터|poster/i.test(prompt))return portrait;
 if(/배너|banner|게임\s*배경|배경\s*(?:이미지|그림|화면)/i.test(prompt))return landscape;
 return square;
}

export function imageCost(usage){
 const count=value=>Number.isFinite(value)&&value>=0?value:0;
 if(!usage||!Number.isFinite(usage.output_tokens))return null;
 const details=usage.input_tokens_details;
 const imageInput=count(details?.image_tokens);
 const textInput=Number.isFinite(details?.text_tokens)?count(details.text_tokens):Math.max(0,count(usage.input_tokens)-imageInput);
 return Number((textInput*TEXT_INPUT_USD+imageInput*IMAGE_INPUT_USD+count(usage.output_tokens)*IMAGE_OUTPUT_USD).toFixed(6));
}

const reply=(data,status=200,headers={})=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
const BILLING_CODES=new Set(['insufficient_quota','billing_hard_limit_reached','billing_not_active','credit_balance_exhausted','organization_spend_limit_exceeded','project_spend_limit_exceeded','organization_usage_limit_exceeded']);
const SAFETY_CODES=new Set(['moderation_blocked','content_policy_violation','safety_violation']);
// Upstream text is used only to choose a message; it is never returned or logged.
async function upstreamError(response){
 let error={};
 try{error=(await response.json())?.error||{};}catch{}
 const status=response.status,code=String(error.code||''),type=String(error.type||'');
 if(BILLING_CODES.has(code)||type==='insufficient_quota'||status===402)return reply({error:'이미지 생성 API의 사용 잔액이나 한도가 부족합니다. 선생님께 알려 주세요.'},402);
 if(status===401)return reply({error:'서버의 이미지 생성 API 키를 확인해 주세요. 선생님께 알려 주세요.'},502);
 if(status===403||status===404)return reply({error:'서버의 이미지 생성 모델 사용 권한을 확인해 주세요. 선생님께 알려 주세요.'},502);
 if(status===429||code==='slow_down'||code==='server_is_overloaded'){
  const wait=response.headers.get('Retry-After'),seconds=/^\d{1,4}$/.test(wait||'')?wait:'30';
  return reply({error:'이미지 생성 요청이 몰려 있습니다. 잠시 후 다시 보내 주세요.'},429,{'Retry-After':seconds});
 }
 if(SAFETY_CODES.has(code))return reply({error:'안전 기준 때문에 이 이미지를 만들 수 없습니다. 설명이나 첨부한 그림을 바꾸어 다시 요청해 주세요.'},400);
 if(status>=400&&status<500)return reply({error:'이 요청으로 이미지를 만들지 못했습니다. 설명이나 첨부한 그림을 바꾸어 다시 요청해 주세요.'},400);
 return reply({error:'이미지 생성 모델에 연결하지 못했습니다. 잠시 후 다시 요청해 주세요.'},502);
}
function imageFile(dataUrl,index){
 const [,type,base64]=dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/);
 let bytes;
 if(Uint8Array.fromBase64)bytes=Uint8Array.fromBase64(base64);
 else{const binary=atob(base64);bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);}
 return [new Blob([bytes],{type}),'reference-'+(index+1)+'.'+(type==='image/jpeg'?'jpg':type.slice(6))];
}
export async function generateImage(prompt,env,signal,images=[]){
 if(!env.HAIKU_IMAGE_OPENAI_KEY)return reply({error:'서버의 이미지 생성 API 연결 설정을 확인해 주세요. 선생님께 알려 주세요.'},503);
 const deadline=AbortSignal.timeout(120000);
 try{
  const fields={model:IMAGE_MODEL,prompt,n:1,size:imageSize(prompt),quality:'low',output_format:'png'};
  const headers={Authorization:'Bearer '+env.HAIKU_IMAGE_OPENAI_KEY};
  let url='https://api.openai.com/v1/images/generations',body;
  if(images.length){
   url='https://api.openai.com/v1/images/edits';
   body=new FormData();
   for(const [name,value] of Object.entries(fields))body.append(name,String(value));
   images.forEach((image,index)=>{const [file,name]=imageFile(image,index);body.append('image[]',file,name);});
  }else{headers['Content-Type']='application/json';body=JSON.stringify(fields);}
  const response=await fetch(url,{method:'POST',headers,signal:AbortSignal.any([signal,deadline]),body});
  if(!response.ok)return await upstreamError(response);
  if(Number(response.headers.get('content-length'))>20*1024*1024)throw Error('large');
  const data=await response.json();
  const base64=data.data?.[0]?.b64_json;
  if(typeof base64!=='string'||base64.length>14*1024*1024||!base64.length||base64.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))throw Error('invalid');
  const prefix=atob(base64.slice(0,32));
  const mime=prefix.startsWith('\x89PNG\r\n\x1a\n')?'image/png':prefix.startsWith('\xff\xd8\xff')?'image/jpeg':prefix.startsWith('RIFF')&&prefix.slice(8,12)==='WEBP'?'image/webp':null;
  if(!mime)throw Error('format');
  return reply({type:'image',model:IMAGE_MODEL,image:'data:'+mime+';base64,'+base64,mediaType:mime,costUsd:imageCost(data.usage)});
 }catch{
  if(signal.aborted)return reply({error:'이미지 생성을 중지했습니다.'},502);
  if(deadline.aborted)return reply({error:'이미지 생성 시간이 길어지고 있습니다. 잠시 후 다시 요청해 주세요.'},504);
  return reply({error:'이미지 생성 결과를 받지 못했습니다. 다시 요청해 주세요.'},502);
 }
}
