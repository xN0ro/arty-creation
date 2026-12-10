'use strict';

(() => {
  const base=salesPath+'/phone';
  let device,loadingSdk,activeCall,dock,registered=false;
  const channel=(suffix,method,body)=>api(base+suffix,method,body);
  const status=()=>channel('/status');
  function message(title,detail,actions=[]){
    dock?.remove();
    dock=element('section',document.body,{class:'call-dock',role:'status','aria-label':T('Business phone','Téléphone professionnel')});
    icon('phone',dock);
    const copy=element('div',dock);
    element('strong',copy,{text:title});
    if(detail)element('small',copy,{text:detail});
    for(const action of actions)button(dock,action.label,action.run,{class:action.class||'button'});
  }
  function close(){dock?.remove();dock=null;}
  function finish(title){
    activeCall=null;
    message(title,'',[{label:T('Dismiss','Fermer'),run:close}]);
    window.dispatchEvent(new Event('arty-phone-updated'));
  }
  const hangup=()=>activeCall?.disconnect();
  function monitor(call){
    call.on('accept',()=>message(T('Call connected','Appel connecté'),call.parameters?.From||'',[
      {label:T('Mute','Couper le micro'),run:event=>{
        const muted=!call.isMuted();
        call.mute(muted);
        text(event.currentTarget.firstElementChild,muted?T('Unmute','Rétablir le micro'):T('Mute','Couper le micro'));
      }},
      {label:T('Hang up','Raccrocher'),run:hangup,class:'button primary'},
    ]));
    call.on('disconnect',()=>finish(T('Call ended','Appel terminé')));
    call.on('cancel',()=>finish(T('Caller hung up','L’appelant a raccroché')));
    call.on('reject',()=>finish(T('Call declined','Appel refusé')));
    call.on('error',()=>finish(T('The call could not be completed','L’appel n’a pas pu être effectué')));
  }
  function voiceLibrary(){
    if(window.Twilio?.Device)return Promise.resolve();
    if(!loadingSdk)loadingSdk=new Promise((resolve,reject)=>{
      const script=element('script',document.head,{src:'/api/crm/voice-sdk'});
      script.onload=()=>window.Twilio?.Device?resolve():reject(new Error(T('Voice unavailable','Téléphonie indisponible')));
      script.onerror=()=>{loadingSdk=null;reject(new Error(T('Voice unavailable','Téléphonie indisponible')));};
    });
    return loadingSdk;
  }
  async function start(register=false){
    if(!device){
      const output=await channel('/voice-token');
      if(output.mode==='mock')return null;
      await voiceLibrary();
      device=new window.Twilio.Device(output.token,{enableRingingState:true,logLevel:1});
      device.on('tokenWillExpire',()=>channel('/voice-token').then(({token})=>device?.updateToken(token)).catch(disconnect));
      device.on('registered',()=>{registered=true;});
      device.on('unregistered',()=>{registered=false;});
      device.on('incoming',call=>{
        if(activeCall){call.ignore();return;}
        activeCall=call;
        monitor(call);
        message(T('Incoming call','Appel entrant'),call.parameters?.From||'',[
          {label:T('Answer','Répondre'),run:()=>call.accept(),class:'button primary'},
          {label:T('Decline','Refuser'),run:()=>call.reject()},
        ]);
      });
      device.on('error',()=>finish(T('Business phone is unavailable','Téléphone professionnel indisponible')));
    }
    if(register&&!registered)await device.register();
    return device;
  }
  async function receive(){
    const available=await start(true);
    message(available?T('Ready to receive calls','Prêt à recevoir des appels'):T('Phone simulation ready','Simulation téléphonique prête'),'',
      [{label:T('Dismiss','Fermer'),run:close}]);
  }
  async function call(conversation){
    if(activeCall)throw new Error(T('End the current call first.','Terminez d’abord l’appel en cours.'));
    const voice=await start();
    const result=await channel('/conversations/'+conversation.id+'/call','POST',{});
    if(!voice){
      await channel('/mock-call','POST',{intent:result.intent});
      finish(T('Simulated call completed','Appel simulé terminé'));
      return;
    }
    activeCall=await voice.connect({params:{Intent:result.intent}});
    monitor(activeCall);
    message(T('Calling','Appel en cours'),conversation.phone,[{label:T('Hang up','Raccrocher'),run:hangup}]);
  }
  function disconnect(){
    if(device)device.destroy();
    device=null;activeCall=null;registered=false;close();
  }
  async function open(record,mode){
    const row=await channel('/conversations','POST',{recordId:record.id});
    await navigate(mode==='call'?'calls':'sms',true,null,{params:{conversation:row.id,medium:'phone'}});
    if(mode==='call')try{await call(row);}catch(error){message(T('Unable to call','Appel indisponible'),error.message,
      [{label:T('Dismiss','Fermer'),run:close}]);}
  }
  async function settings(host){
    const current=await status();
    const card=panelFor(host,T('Business phone and SMS','Téléphone professionnel et SMS'),'phone');
    const copy=element('div',card,{class:'detail-body'});
    describe(copy,[
      [T('Provider','Fournisseur'),current.provider],
      [T('Connection','Connexion'),current.mock?T('Synthetic testing','Tests synthétiques'):current.enabled?T('Configured','Configuré'):T('Awaiting configuration','Configuration requise')],
      [T('Business numbers','Numéros professionnels'),current.lines.join(' · ')||'—'],
      [T('SMS sending','Envoi de SMS'),current.sms?T('Available','Disponible'):T('Disabled','Désactivé')],
      [T('Browser calls','Appels dans le navigateur'),current.voice?T('Available','Disponible'):T('Disabled','Désactivé')],
      [T('Call recording','Enregistrement des appels'),T('Off','Désactivé')],
    ]);
    if(current.voice)button(copy,T('Enable incoming calls in this browser','Activer les appels entrants dans ce navigateur'),
      ()=>receive().catch(error=>element('p',copy,{class:'notice',role:'alert',text:error.message})),{icon:'phone'});
    element('p',copy,{class:'dim',text:T('An administrator configures numbers and credentials on the server.','Un administrateur configure les numéros et les identifiants sur le serveur.')});
    button(copy,T('Google Workspace','Google Workspace'),()=>navigate('workspace',true),{icon:'calendar'});
  }
  window.ARTYPhone={status,channel,call,receive,open,settings,disconnect};
})();
