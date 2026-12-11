'use strict';
const catalog=require('./event-offerings-catalog');
// Keep historical data untouched; retired admin endpoints cannot alter it.
module.exports=function mountEventOptions(app,{adminOnly}){
  app.get('/api/event-options',(req,res)=>{res.set('Cache-Control','no-store');res.json(catalog.list());});
  const retired=(req,res)=>res.status(410).json({error:req.locale==='en'?'Event offerings are maintained in the website code.':'Les offres événementielles sont définies dans le code du site.'});
  app.get('/api/admin/event-options',adminOnly,retired);
  app.post('/api/admin/event-options',adminOnly,retired);
  app.put('/api/admin/event-options/:id',adminOnly,retired);
  app.delete('/api/admin/event-options/:id',adminOnly,retired);
};
