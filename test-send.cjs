// Offline application regression: Web APIs and DOM stubbed; no real mail is sent.
const fs=require('fs'),vm=require('vm'),assert=require('node:assert/strict');
const {createRequire}=require('module');
const runtimeRequire=process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES?createRequire(process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES+'/test.cjs'):require;
const original=fs.readFileSync(__dirname+'/index.html','utf8');
new vm.Script(original.match(/<script>([\s\S]*?)<\/script>/)[1]);
// Skip automatic FFmpeg warmup; exercise the unmodified application functions and UI.
const html=original.replace("window.addEventListener('load',()=>{","window.__warmup=()=>{").replace('},{once:true});','};');
let browser,passed=0;
function makeVMPage(){
  const elements=new Map(),storage=new Map();let context;
  const element=()=>({value:'',textContent:'',checked:false,files:[],style:{},dataset:{},classList:{toggle(){}},addEventListener(){},setAttribute(){},hasAttribute(){return true;},removeAttribute(){},replaceChildren(){},focus(){},checkValidity(){return true;},reportValidity(){return true;}});
  return {
    on(){},route:async()=>{},title:async()=>original.match(/<title>(.*?)<\/title>/)[1],
    goto:async()=>{
      const document={visibilityState:'visible',getElementById(id){if(!elements.has(id))elements.set(id,element());return elements.get(id);},createElement:element,addEventListener(){}};
      context=vm.createContext({document,navigator:{onLine:true,userAgent:'Android test',deviceMemory:8},location:{href:'https://sender.test/'},Blob,Response,Headers,URL,TextEncoder,TextDecoder,AbortController,performance,crypto:require('node:crypto').webcrypto,btoa,atob,setTimeout,clearTimeout,setInterval(fn,ms){const t=setInterval(fn,ms);t.unref();return t;},clearInterval,console,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},addEventListener(){},google:{accounts:{oauth2:{}}},scheduler:{yield:async()=>{}}});
      vm.runInContext('window=globalThis',context);
      vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],context);
    },
    evaluate:async(fn,arg)=>{context.__arg=arg;const result=await vm.runInContext('('+fn.toString()+')(__arg)',context);return result===undefined?undefined:JSON.parse(JSON.stringify(result));}
  };
}
async function test(name,fn){await fn();passed++;console.log('PASS '+name);}
async function setup(page){
  await page.route('**/*',route=>route.request().url()==='https://sender.test/'?route.fulfill({contentType:'text/html',body:html}):route.fulfill({contentType:'application/javascript',body:''}));
  await page.goto('https://sender.test/');
  await page.evaluate(()=>{
    acceptToken({access_token:'mock-token',expires_in:3600});
    $('recipient').value='test@example.invalid';$('subject').value='離線測試';
    window.__requests=[];window.__mode='success';window.__active=0;window.__peak=0;
    window.fetch=async(url,options={})=>{
      window.__requests.push({url,method:options.method});
      if(window.__mode==='network')throw new TypeError('Failed to fetch');
      if(window.__mode==='unauthorized')return new Response('{"error":{"message":"expired"}}',{status:401});
      if(window.__mode==='reject')return new Response('{"error":{"message":"invalid"}}',{status:400});
      if(window.__mode==='server')return new Response('{}',{status:503});
      if(window.__mode==='missingID')return new Response('{}',{status:200});
      if(window.__mode==='resume')return new Response('{"id":"old-session-completed"}',{status:200});
      const json=JSON.parse(await options.body.text());
      if(!/^[A-Za-z0-9_-]+$/.test(json.raw))throw Error('invalid base64url');
      const mime=atob(json.raw.replace(/-/g,'+').replace(/_/g,'/'));
      const part=mime.split('Content-Transfer-Encoding: base64\r\n\r\n').at(-1).split('\r\n--')[0].replace(/\s/g,'');
      const data=atob(part);
      if(data.length!==window.__size)throw Error('attachment length changed');
      for(let i=0;i<data.length;i++)if(data.charCodeAt(i)!==(i*17+3)%256)throw Error('attachment changed at '+i);
      window.__active++;window.__peak=Math.max(window.__peak,window.__active);
      await new Promise(r=>setTimeout(r,40));window.__active--;
      return new Response(JSON.stringify({id:'mock-id-'+window.__requests.length}),{status:200});
    };
    window.__seed=(count=1,size=9000)=>{
      window.__size=size;window.__requests=[];window.__peak=0;window.__active=0;
      stopRequested=false;sessionTestMode=false;prepared=true;resetSendBudget();batchPlan=null;adaptiveSendConcurrency=2;
      const a=Uint8Array.from({length:size},(_,i)=>(i*17+3)%256);
      items=Array.from({length:count},(_,i)=>({name:String(i+1).padStart(4,'0')+'.mp4',state:'ready',blob:new Blob([a],{type:'video/mp4'}),validated:true,size}));
    };
  });
}
(async()=>{
  let page;
  if(process.env.RUN_BROWSER_TESTS){
    const {chromium}=runtimeRequire('playwright');
    browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
    page=await browser.newPage({viewport:{width:393,height:852}});
  }else page=makeVMPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));await setup(page);
  await test('full application starts without script errors',async()=>{assert.deepEqual(errors,[]);assert.match(await page.title(),/v10.21/);});
  await test('JSON Blob preserves arbitrary bytes across 1MiB and base64 boundaries',async()=>{
    const result=await page.evaluate(async()=>{
      const sizes=[0,1,2,3,1024*1024-1,1024*1024,1024*1024+1,2*1024*1024+2];
      for(const n of sizes){const bytes=Uint8Array.from({length:n},(_,i)=>(i*29+7)%256);const body=await mimeToJSONBlob(new Blob([bytes]));const raw=JSON.parse(await body.text()).raw;const got=atob(raw.replace(/-/g,'+').replace(/_/g,'/'));if(got.length!==n)throw Error('wrong length '+n);for(let i=0;i<n;i++)if(got.charCodeAt(i)!==bytes[i])throw Error('wrong byte '+i);}
      return sizes.length;
    });assert.equal(result,8);
  });
  await test('19MiB attachment: exact MIME/JSON round trip through standard API',async()=>{
    const r=await page.evaluate(async()=>{__seed(1,19*1024*1024-1);await sendQueue();return {state:items[0].state,id:items[0].gmailId,requests:__requests,used:sendBudget.used};});
    assert.equal(r.state,'sent');assert.match(r.id,/mock-id/);assert.equal(r.used,19*1024*1024-1);assert.equal(r.requests.length,1);assert.equal(r.requests[0].url,'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
  });
  await test('two uploads overlap, completed items skipped on repeat',async()=>{
    const r=await page.evaluate(async()=>{__seed(3);await sendQueue();await sendQueue();return {states:items.map(x=>x.state),requests:__requests.length,peak:__peak,used:sendBudget.used};});
    assert.deepEqual(r.states,['sent','sent','sent']);assert.equal(r.requests,3);assert.equal(r.peak,2);assert.equal(r.used,27000);
  });
  for(const mode of ['network','server','missingID'])await test(mode+': stop on uncertain result; never retry or switch API',async()=>{
    const r=await page.evaluate(async mode=>{__seed(3);__mode=mode;adaptiveSendConcurrency=1;await sendQueue();stopRequested=false;await sendQueue();return {states:items.map(x=>x.state),requests:__requests.length,reserved:sendBudget.reserved};},mode);
    assert.deepEqual(r.states,['uncertain','ready','ready']);assert.equal(r.requests,1);assert.equal(r.reserved,9000);
  });
  await test('HTTP 400 explicit failure: budget released; no media fallback',async()=>{
    const r=await page.evaluate(async()=>{__seed();__mode='reject';await sendQueue();return {state:items[0].state,attempted:items[0].jsonAttempted,n:__requests.length,reserved:sendBudget.reserved};});
    assert.equal(r.state,'failed');assert.equal(r.attempted,false);assert.equal(r.n,1);assert.equal(r.reserved,0);
  });
  await test('HTTP 401 clears authorization and stops',async()=>{
    const r=await page.evaluate(async()=>{__seed();__mode='unauthorized';await sendQueue();return {state:items[0].state,token,n:__requests.length};});assert.equal(r.state,'failed');assert.equal(r.token,'');assert.equal(r.n,1);
    await page.evaluate(()=>acceptToken({access_token:'mock-token',expires_in:3600}));
  });
  await test('test mode, pause and expired auth never reach send API',async()=>{
    const r=await page.evaluate(async()=>{let stopped=0;for(const mode of ['test','pause','auth']){__seed();__mode='success';if(mode==='test')sessionTestMode=true;if(mode==='pause')stopRequested=true;if(mode==='auth')tokenExpiresAt=1;try{await sendOne(items[0],0);}catch{stopped++;}sessionTestMode=false;stopRequested=false;acceptToken({access_token:'mock-token',expires_in:3600});}return {stopped,n:__requests.length};});assert.equal(r.stopped,3);assert.equal(r.n,0);
  });
  await test('old ambiguous media/JSON attempts remain blocked after upgrade',async()=>{
    const r=await page.evaluate(async()=>{let blocked=0;for(const key of ['mediaAttempted','jsonAttempted']){__seed();items[0][key]=true;try{await sendOne(items[0],0);}catch(e){if(e.delivery==='uncertain')blocked++;}}return {blocked,n:__requests.length};});assert.equal(r.blocked,2);assert.equal(r.n,0);
  });
  await test('existing resumable session queried at same URL without new POST',async()=>{
    const r=await page.evaluate(async()=>{__seed();__mode='resume';const mime=await makeMimeMessage(items[0],0);freezeMailRecipe(items[0],0);const fixed=await makeMimeMessage(items[0],0);items[0].upload={url:'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?upload_id=mock',size:fixed.size,offset:0,attempted:true,mayComplete:true};const result=await sendOne(items[0],0);return {result,requests:__requests};});assert.equal(r.result.id,'old-session-completed');assert.equal(r.requests.length,1);assert.equal(r.requests[0].method,'PUT');assert.match(r.requests[0].url,/upload_id=mock$/);
  });
  await test('1.8GB cap with two workers cannot overrun reservations',async()=>{
    const r=await page.evaluate(async()=>{__seed(3);__mode='success';sendBudget.used=SEND_WINDOW_BYTES-18000;await sendQueue();return {states:items.map(x=>x.state),used:sendBudget.used,reserved:sendBudget.reserved,paused:sendBudget.paused,n:__requests.length};});assert.deepEqual(r.states,['sent','sent','ready']);assert.equal(r.used,1800000000);assert.equal(r.reserved,0);assert.equal(r.paused,true);assert.equal(r.n,2);
  });
  await test('container signatures route non-MP4 sources without changing bytes',async()=>{
    const r=await page.evaluate(async()=>{const ts=new Uint8Array(188*5);for(let n=0;n<5;n++)ts[n*188]=0x47;return [await inspectSourceContainer(new Blob([ts])),await inspectSourceContainer(new Blob([new Uint8Array([0x1a,0x45,0xdf,0xa3])])),await inspectSourceContainer(new Blob(['unknown']))];});assert.deepEqual(r,['MPEG-TS','Matroska/WebM','']);
  });
  await test('checkpoint recovery retains confirmed and uncertain states',async()=>{
    const r=await page.evaluate(()=>{__seed(2);const saved=items.map(x=>summarizeItem(x));saved[0].state='sent';saved[0].gmailId='confirmed';saved[1].state='uncertain';saved[1].mediaAttempted=true;const plan={restoreBatch:saved};applyRecoveryToGroup(plan,items,0);return items.map(x=>({state:x.state,blob:!!x.blob,attempted:!!x.mediaAttempted}));});assert.deepEqual(r,[{state:'sent',blob:false,attempted:false},{state:'uncertain',blob:true,attempted:true}]);
  });
  assert.deepEqual(errors,[]);console.log(`Passed ${passed} regression groups. All requests mocked; actual emails: 0.`);
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();});
