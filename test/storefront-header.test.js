'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
const app=read('app.js'),mobile=read('mobile.js'),html=read('index.html'),css=read('storefront-header.css');
function between(source,from,to){const a=source.indexOf(from),b=source.indexOf(to,a);assert.ok(a>=0&&b>a,from);return source.slice(a,b);}
function setup(){
  const nodes=Object.fromEntries(['navAuth','cartBtn','cartCount','mobileCartButton','mobileCartCount'].map(id=>[id,{hidden:false,textContent:'',attributes:{},setAttribute(k,v){this.attributes[k]=v;}}]));
  const context=vm.createContext({cart:[],currentUser:null,window:{},document:{getElementById:id=>nodes[id]},safeAttr:v=>v,designStudioIcon:()=>'<svg aria-hidden="true"></svg>',I18n:{html:(strings,...values)=>String.raw({raw:strings},...values),t:(key,args=[])=>key.replace(/\{(\d+)\}/g,(_,i)=>args[i]??'')}});
  vm.runInContext(between(app,'function navCartQuantity(){','// ===== DATA =====')+'\n'+between(app,'function updateCartUI(){','function getSubtotal(){')+'\n'+between(mobile,'function syncMobileCart(','function syncMobileFilters(){'),context);
  return {nodes,context,run:code=>vm.runInContext(code,context)};
}
test('empty cart is hidden immediately during auth rerenders and mobile initialization',()=>{
  const {nodes,run}=setup();
  run('updateAuthUI()');
  assert.match(nodes.navAuth.innerHTML,/id="cartCount"[^>]* hidden><\/span>/);
  assert.match(nodes.navAuth.innerHTML,/class="[^"]*nav-signin"/);
  assert.match(nodes.navAuth.innerHTML,/class="[^"]*nav-signup"/);
  assert.match(nodes.navAuth.innerHTML,/onclick="openCart\(\)"/);
  assert.doesNotMatch(nodes.navAuth.innerHTML,/🛒/);
  run('updateCartUI()');
  for(const id of ['cartCount','mobileCartCount']){assert.equal(nodes[id].hidden,true);assert.equal(nodes[id].textContent,'');}
  assert.equal(nodes.mobileCartButton.hidden,false);
  assert.match(html,/id="mobileCartCount"[^>]* hidden><\/span>/);
  assert.match(css,/#mobileCartCount\)\[hidden\][^{]*\{display:none!important\}/);
});
test('both badges share numeric quantity, plural labels, overflow and clearing',()=>{
  const {nodes,run}=setup();
  for(const [items,count,label] of [[[{qty:'2'},{qty:1}],'3','Panier, 3 articles'],[[{qty:1}],'1','Panier, 1 article'],[[{qty:125}],'99+','Panier, 125 articles'],[[{qty:-4},{qty:'invalid'}],'','Panier'],[[],'','Panier']]){
    run('cart='+JSON.stringify(items)+';updateAuthUI();updateCartUI()');
    for(const id of ['cartCount','mobileCartCount']){assert.equal(nodes[id].textContent,count);assert.equal(nodes[id].hidden,!count);}
    for(const id of ['cartBtn','mobileCartButton'])assert.equal(nodes[id].attributes['aria-label'],label);
    assert.match(nodes.navAuth.innerHTML,count?new RegExp('id="cartCount"[^>]*>'+count.replace('+','\\+')+'<'): /id="cartCount"[^>]* hidden><\/span>/);
  }
});
test('desktop styles reserve independent nav and auth widths without changing mobile breakpoint',()=>{
  assert.match(css,/min-width:1241px/);assert.match(css,/max-width:1240px/);
  assert.match(css,/#navbar \.nav-links\{flex:1 0 auto;min-width:max-content/);
  assert.match(css,/#navbar \.nav-auth\{flex:0 0 auto!important;min-width:max-content/);
  assert.match(mobile,/matchMedia\('\(max-width:1240px\)'\)/);
  assert.match(html,/storefront-header\.css\?v=20261211-2/);
});

test('header preserves the original outlined navigation pills and the updated account controls',()=>{
  const original=read('styles.css');
  assert.match(original,/\.nav-links > a,\.nav-links > \.nav-item > a\{[^}]*border-radius:50px;[^}]*border:2px solid var\(--teal\)/);
  assert.doesNotMatch(css,/#navbar \.nav-links>a,#navbar \.nav-links>\.nav-item>a\{[^}]*(?:background:|border:|border-radius:|color:)/);
  assert.match(css,/#navbar \.nav-auth>\.nav-signup\{background:var\(--nav-accent\)/);
  assert.match(css,/#navbar \.nav-auth>\.nav-signin\{background:transparent/);
});
