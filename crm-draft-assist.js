'use strict';

const f=require('./crm-sales-fields');

const purposes={
  quote:'a follow-up asking whether the customer has questions about an existing proposal',
  meeting:'a thank-you following a meeting, prompting the sender to fill in agreed next steps',
  event:'a request to confirm the preferred date, venue, and number of participants',
};

function configuration(env=process.env) {
  const model=String(env.ARTY_CRM_DRAFT_MODEL||'').trim();
  if(!model||model.length>100)return null;
  try {
    const endpoint=new URL(env.ARTY_CRM_DRAFT_MODEL_URL);
    if(endpoint.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(endpoint.hostname)||
      endpoint.username||endpoint.password||endpoint.search||endpoint.hash||!endpoint.pathname.endsWith('/chat/completions'))return null;
    return {model,endpoint};
  } catch {return null;}
}

async function boundedJson(response) {
  const reader=response.body?.getReader();
  if(!reader)throw new Error('No model response');
  let received=0;
  const decoder=new TextDecoder();
  let text='';
  try {
    for(;;) {
      const part=await reader.read();
      if(part.done)break;
      received+=part.value.byteLength;
      if(received>65536)throw new Error('Model response exceeded the size limit');
      text+=decoder.decode(part.value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } finally {
    void reader.cancel().catch(()=>{});
  }
}

async function draft(input, fetcher=fetch) {
  f.object(input);
  const {purpose,language}=input;
  if(!Object.hasOwn(purposes,purpose)||!['fr','en'].includes(language))f.invalid();
  const config=configuration();
  if(!config)throw new f.SalesError(503,'The local draft model is unavailable.','Le modèle de brouillon local est indisponible.');
  const messages=[{role:'system',content:'Write a short, plain-text Arty business email draft. Return a JSON object with subject and body strings only. Omit greetings and signatures. Do not invent names, dates, prices, facts or promises.'},
    {role:'user',content:'Write in '+(language==='fr'?'Canadian French':'Canadian English')+' for this purpose: '+purposes[purpose]+'.'}];
  try {
    const response=await fetcher(config.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({model:config.model,messages,max_tokens:320,temperature:0.3})});
    if(!response.ok)throw new Error('Model request failed');
    const payload=await boundedJson(response);
    const output=JSON.parse(payload.choices[0].message.content);
    const subject=f.text(output.subject,180),body=f.text(output.body,2400);
    if(!subject||!body||/[\r\n]/.test(subject))throw new Error('Invalid draft text');
    return {subject,body};
  } catch {
    throw new f.SalesError(502,'The local model couldn’t produce a draft. Select a draft starter or write your own.','Le modèle local n’a pas pu produire de brouillon. Choisissez un exemple ou rédigez votre message.');
  }
}

module.exports={configuration,draft};
