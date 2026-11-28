import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const root=path.resolve(new URL('..',import.meta.url).pathname);
let count=0;
function walk(directory) {
  for(const item of fs.readdirSync(directory,{withFileTypes:true})) {
    if(['.git','.local','.runtime','node_modules','__pycache__'].includes(item.name)) continue;
    const file=path.join(directory,item.name);
    if(item.isDirectory()) walk(file);
    else if(file.endsWith('.mjs')||file.endsWith('.js')) {execFileSync(process.execPath,['--check',file],{stdio:'inherit'});count++;}
  }
}
walk(root);console.log('Syntax checks passed for '+count+' JavaScript modules.');
