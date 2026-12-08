import ts from 'typescript';
import {readFileSync} from 'node:fs';
const path='node_modules/shaka-player/dist/shaka-player.compiled.d.ts';
const text=readFileSync(path,'utf8');
const packageInfo=JSON.parse(readFileSync('node_modules/shaka-player/package.json','utf8'));
console.log('Shaka installed package:',JSON.stringify({version:packageInfo.version,types:packageInfo.types,typings:packageInfo.typings,main:packageInfo.main,exports:packageInfo.exports}));
const file=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true);
for(const statement of file.statements){
  if(ts.isExportAssignment(statement)||ts.isExportDeclaration(statement)){
    console.log('SDK export:',statement.getText(file).slice(0,1200));
  }else if(ts.isModuleDeclaration(statement)){
    console.log('SDK namespace:',statement.name.getText(file), 'modifiers:',statement.modifiers?.map(x=>x.getText(file)).join(' '));
  }else if(statement.modifiers?.some(x=>x.kind===ts.SyntaxKind.ExportKeyword)){
    console.log('SDK exported declaration:',statement.name?.getText(file)??statement.getText(file).slice(0,140));
  }
}
console.log('SDK declaration end:',text.slice(-1800));
