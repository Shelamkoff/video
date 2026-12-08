import ts from 'typescript';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const configPath=resolve(root,'tsconfig.sdk.json');
const formatHost={getCanonicalFileName:path=>path,getCurrentDirectory:()=>root,getNewLine:()=>'\n'};
const output=diagnostics=>ts.formatDiagnosticsWithColorAndContext(diagnostics,formatHost);
const config=ts.readConfigFile(configPath,ts.sys.readFile);
if(config.error){console.error(output([config.error]));process.exit(1)}
const parsed=ts.parseJsonConfigFileContent(config.config,ts.sys,root,undefined,configPath);
if(parsed.errors.length){console.error(output(parsed.errors));process.exit(1)}
if(parsed.options.skipLibCheck!==false||parsed.options.strict!==true)throw Error('SDK checks must remain strict with skipLibCheck disabled');

const program=ts.createProgram(parsed.fileNames,parsed.options);
const diagnostics=ts.getPreEmitDiagnostics(program);
const vimeoPath=resolve(root,'node_modules/@vimeo/player/types/player.d.ts');
const vimeoVersion=JSON.parse(readFileSync(resolve(root,'node_modules/@vimeo/player/package.json'),'utf8')).version;
// Vimeo 2.30.4 ships two unresolved imports for its unused Timing Object
// integration. Neither module is used by this library. Do not ignore other
// declaration errors or widen the application's provider contracts.
const isKnownVendorDiagnostic=diagnostic=>{
  if(vimeoVersion!=='2.30.4'||!diagnostic.file||resolve(diagnostic.file.fileName)!==vimeoPath)return false;
  const message=ts.flattenDiagnosticMessageText(diagnostic.messageText,'\n');
  return diagnostic.code===2307&&message==="Cannot find module 'timing-object' or its corresponding type declarations."||
    diagnostic.code===7016&&message.startsWith("Could not find a declaration file for module '../src/lib/timing-src-connector'.");
};
const upstream=diagnostics.filter(isKnownVendorDiagnostic);
const remaining=diagnostics.filter(diagnostic=>!isKnownVendorDiagnostic(diagnostic));
if(upstream.length)console.warn('Known upstream Vimeo 2.30.4 declaration diagnostics (unused Timing Object integration):\n'+output(upstream));
if(remaining.length){console.error(output(remaining));process.exitCode=1}
else console.log('SDK contract checks passed: HLS.js, Shaka, YouTube and Vimeo; skipLibCheck=false; '+upstream.length+' known vendor diagnostics');
