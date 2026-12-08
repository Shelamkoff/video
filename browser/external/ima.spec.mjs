import {test,expect} from '@playwright/test';

// Google's published Single Inline Linear TEST tag; never substitute a
// monetized publisher tag for this automated network acceptance check.
const sampleTag='https://pubads.g.doubleclick.net/gampad/ads?iu=/21775744923/external/single_ad_samples&sz=640x480&cust_params=sample_ct%3Dlinear&ciu_szs=300x250%2C728x90&gdfp_req=1&output=vast&unviewed_position_start=1&env=vp&correlator=';

test('real IMA SDK completes the official linear VAST sample',async({page})=>{
  const failures=[];
  page.on('requestfailed',request=>{
    try{const host=new URL(request.url()).hostname;if(/(^|\.)(googleapis\.com|doubleclick\.net|googlevideo\.com|gstatic\.com)$/.test(host))failures.push({host,error:request.failure()?.errorText})}catch{}
  });
  try{
    await page.goto('/browser/streaming.html');
    await page.addScriptTag({url:'https://imasdk.googleapis.com/js/sdkloader/ima3.js'});
    await page.waitForFunction(()=>typeof window.google?.ima?.AdsLoader==='function',null,{timeout:20000});
    await page.evaluate(async tag=>{
      const {createImaAdProvider}=await import('/src/ads/ima.js');
      document.body.replaceChildren();
      const container=document.createElement('div'),button=document.createElement('button');
      container.style.cssText='position:relative;width:640px;height:480px;background:#111';
      button.textContent='Start IMA test';document.body.append(container,button);
      const ima=window.google.ima;
      const display=new ima.AdDisplayContainer(container);
      const loader=new ima.AdsLoader(display);
      const controller=new AbortController();
      const evidence={outcome:null,error:null,starts:0,version:loader.getVersion()};
      window.imaTest={display,loader,controller,evidence};
      const provider=createImaAdProvider(ima,loader,{
        createRequest(){
          const request=new ima.AdsRequest();
          request.adTagUrl=tag+Math.floor(Math.random()*1e12);
          request.linearAdSlotWidth=640;request.linearAdSlotHeight=480;
          request.nonLinearAdSlotWidth=0;request.nonLinearAdSlotHeight=0;
          request.setAdWillAutoPlay(false);
          return request;
        },getSize:()=>({width:640,height:480})
      });
      button.addEventListener('click',()=>{
        try{
          display.initialize();
          provider.playBreak({break:{id:'sample',position:'pre'},sourceRevision:0,signal:controller.signal,
            markStarted(){evidence.starts++;return !controller.signal.aborted}
          }).then(outcome=>{evidence.outcome=outcome},error=>{evidence.error={name:error?.name,message:error?.message,code:error?.code}})
        }catch(error){evidence.error={name:error?.name,message:error?.message}}
      },{once:true});
    },sampleTag);
    await page.getByRole('button',{name:'Start IMA test'}).click();
    await page.waitForFunction(()=>window.imaTest.evidence.outcome!==null||window.imaTest.evidence.error!==null,null,{timeout:60000});
    const result=await page.evaluate(()=>window.imaTest.evidence);
    expect(result.error).toBeNull();
    expect(result.starts).toBe(1);
    expect(result.outcome).toBe('completed');
  }finally{
    const evidence=await page.evaluate(()=>window.imaTest?.evidence??null).catch(()=>null);
    console.log('IMA SDK evidence',JSON.stringify({evidence,failures:failures.slice(0,20)}));
    await page.evaluate(()=>{
      const test=window.imaTest;if(!test)return;
      test.controller.abort();
      // A test that timed out is closing the page; destroy the host objects.
      try{test.loader.destroy()}finally{test.display.destroy()}
    }).catch(()=>{});
  }
});
