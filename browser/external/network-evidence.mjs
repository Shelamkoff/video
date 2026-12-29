// Playwright emits requestfailed for transport failures, but HTTP errors
// (e.g. rejected manifest requests) arrive as normal responses.
export function collectNetworkFailures(page){
  const failures=[];
  function record(url,details){
    if(failures.length>=20)return;
    const {protocol,hostname:host}=new URL(url);
    if(protocol!=='https:'&&protocol!=='http:')return;
    if(failures.some(f=>f.host===host&&f.status===details.status&&f.error===details.error))return;
    failures.push({host,...details});
  }
  page.on('requestfailed',request=>record(request.url(),{error:request.failure()?.errorText??'request failed'}));
  page.on('response',response=>{
    const status=response.status();
    if(status>=400)record(response.url(),{status});
  });
  return failures;
}
