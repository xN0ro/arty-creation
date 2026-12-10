'use strict';
const {randomBytes}=require('node:crypto');
const twilio=require('./crm-twilio');
const f=require('./crm-sales-fields');
const {service}=require('./crm-phone-service');

function install(app,{pool,route,authorize,readDb},provider=twilio){
  const phone=service(pool,authorize,readDb,provider),base=provider.prefix;
  const ready=()=>provider.config();
  const id=req=>f.uuid(req.params.id),body=req=>f.object(req.body);
  function wrap(method,path,fn){route(method,'/phone'+path,fn);}
  wrap('get','/status',(req,res)=>{
    const ctx=authorize(req),cfg=ready();
    res.json({enabled:Boolean(cfg?.approved),provider:'Twilio',mock:cfg?.mode==='mock',
      sms:Boolean(cfg?.outbound&&(cfg.mode==='mock'||cfg.identityLink)),voice:Boolean(cfg?.voice),outbound:Boolean(cfg?.outbound),
      lines:cfg?.approved?cfg.lines:[],canAssign:ctx.scope.canAssign});
  });
  wrap('get','/conversations',async(req,res)=>res.json(await phone.list(req,req.query)));
  wrap('post','/conversations',async(req,res)=>res.json(await phone.begin(req,body(req))));
  wrap('get','/conversations/:id',async(req,res)=>res.json(await phone.detail(req,id(req))));
  wrap('patch','/conversations/:id',async(req,res)=>res.json(await phone.settings(req,id(req),body(req))));
  wrap('put','/conversations/:id/read',async(req,res)=>{await phone.read(req,id(req));res.sendStatus(204);});
  wrap('put','/conversations/:id/consent',async(req,res)=>res.json(await phone.setConsent(req,id(req),body(req))));
  wrap('post','/conversations/:id/sms',async(req,res)=>res.json(await phone.smsOut(req,id(req),body(req))));
  wrap('post','/conversations/:id/call',async(req,res)=>res.json(await phone.voiceIntent(req,id(req))));
  wrap('get','/voice-token',(req,res)=>{
    const ctx=authorize(req),cfg=ready(),token=provider.token(cfg,ctx.actorId);
    if(!token)return res.sendStatus(503);
    res.json({token,mode:cfg.mode,expiresIn:600});
  });
  wrap('get','/voicemail/:id',async(req,res)=>{
    const data=await phone.playback(req,id(req));
    if(!data)return res.sendStatus(404);
    return res.type('audio/mpeg').set('Cache-Control','private, no-store').send(data);
  });
  wrap('post','/mock-call',async(req,res)=>{
    const ctx=authorize(req);
    if(ready()?.mode!=='mock')return res.sendStatus(404);
    const CallSid='CA'+randomBytes(16).toString('hex');
    const routed=await phone.routeOutbound({CallSid,From:'client:'+provider.id(ctx.actorId),Intent:f.uuid(body(req).intent)});
    if(!routed)return res.sendStatus(403);
    await phone.callResult(CallSid,'completed',18);
    res.json({status:'completed'});
  });

  const xml=provider.xml;
  const twiml=(res,nodes='')=>res.type('text/xml').send('<?xml version="1.0" encoding="UTF-8"?><Response>'+nodes+'</Response>');
  const dial=(tag,to,from='')=>'<Dial action="'+base+'/voice/dial-end" method="POST" timeout="22" answerOnBridge="true"'+
    (from?' callerId="'+xml(from)+'"':'')+'><'+tag+'>'+xml(to)+'</'+tag+'></Dial>';
  const recorder=()=>'<Say language="fr-CA">Veuillez laisser un message après le signal.</Say>'+
    '<Say language="en-CA">Please leave a message after the tone.</Say>'+
    '<Record maxLength="120" playBeep="true" trim="trim-silence" action="'+base+'/voice/closed" method="POST" '+
    'recordingStatusCallback="'+base+'/voice/voicemail" recordingStatusCallbackMethod="POST" recordingStatusCallbackEvent="completed"/><Hangup/>';
  function hook(path,handler){
    app.post(base+path,async(req,res,next)=>{
      const cfg=ready();
      if(!cfg||cfg.mode!=='twilio'||!cfg.approved)return res.sendStatus(404);
      if(!provider.verified(req,cfg))return res.sendStatus(403);
      try{await handler(req,res,cfg);}catch(error){
        if(error instanceof f.SalesError)return res.sendStatus(error.status);
        return next(error);
      }
    });
  }
  hook('/sms',async(req,res)=>{await phone.smsIn(req.body);twiml(res);});
  hook('/delivery',async(req,res)=>{
    await phone.delivery(f.uuid(req.query.id),{sid:req.body.MessageSid,status:req.body.MessageStatus});
    res.sendStatus(204);
  });
  hook('/voice/incoming',async(req,res)=>{
    const entry=await phone.routeInbound(req.body);
    if(entry?.client)return twiml(res,dial('Client',entry.client));
    if(entry){
      await phone.callResult(req.body.CallSid,'no-answer',0);
      if(entry.voicemail)return twiml(res,recorder());
    }
    return twiml(res,'<Hangup/>');
  });
  hook('/voice/outbound',async(req,res)=>{
    const entry=await phone.routeOutbound(req.body);
    return twiml(res,entry?dial('Number',entry.to,entry.from):'<Hangup/>');
  });
  hook('/voice/dial-end',async(req,res,cfg)=>{
    const raw=req.body.DialCallStatus;
    const duration=Math.min(86400,Math.max(0,parseInt(req.body.DialCallDuration,10)||0));
    const status=raw==='answered'?'completed':['completed','busy','failed','no-answer','canceled'].includes(raw)?raw:'failed';
    const result=await phone.callResult(req.body.CallSid,status,duration);
    return twiml(res,result?.missed&&cfg.voicemail?recorder():'<Hangup/>');
  });
  hook('/voice/voicemail',async(req,res)=>{await phone.voicemail(req.body);res.sendStatus(204);});
  hook('/voice/closed',(_req,res)=>twiml(res,'<Hangup/>'));
  return phone;
}
module.exports={install};
