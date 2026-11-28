import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const sameInode=(a,b)=>a.dev===b.dev&&a.ino===b.ino;
const stable=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs'].every(k=>a[k]===b[k]);
function chainFor(root,io){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.normalize(root)!==root)throw new Error('Source cache roots must be fixed canonical directories');
 const chain=[];let current=path.parse(root).root;
 for(const item of ['',...root.slice(current.length).split(path.sep).filter(Boolean)]){
  if(item)current=path.join(current,item);const st=io.lstatSync(current,{bigint:true});
  if(st.isSymbolicLink()||!st.isDirectory())throw new Error('Source cache roots cannot use symlink ancestors');
  chain.push({path:current,dev:st.dev,ino:st.ino});
 }
 if(io.realpathSync(root)!==root)throw new Error('Source cache roots must already be canonical');
 return {root,chain};
}
export function createSourceFreshness({workspace,inputs},{io=fs,maxBytes=2097152}={}){
 const roots=[workspace,...(inputs===null?[]:[inputs])].map(root=>chainFor(root,io)).sort((a,b)=>b.root.length-a.root.length);
 function checkChain(root){for(const old of root.chain){const now=io.lstatSync(old.path,{bigint:true});if(now.isSymbolicLink()||!now.isDirectory()||!sameInode(old,now))throw new Error('Root changed');}}
 return function freshness(view){
  let fd;
  try{
   const file=view?.path;
   if(typeof file!=='string'||!path.isAbsolute(file)||path.normalize(file)!==file||/[\x00-\x1f]/.test(file)||typeof view.sourceSHA256!=='string'||!/^[a-f0-9]{64}$/.test(view.sourceSHA256))throw new Error('Invalid source metadata');
   const root=roots.find(r=>file.startsWith(r.root+path.sep));if(!root)throw new Error('Outside source scope');checkChain(root);
   const parts=path.relative(root.root,file).split(path.sep);let current=root.root,leaf;const checkedPaths=[];
   for(let i=0;i<parts.length;i++){
    current=path.join(current,parts[i]);const st=io.lstatSync(current,{bigint:true});
    if(st.isSymbolicLink()||(i<parts.length-1?!st.isDirectory():!st.isFile()))throw new Error('Unsafe source path');leaf=st;checkedPaths.push({path:current,dev:st.dev,ino:st.ino,directory:i<parts.length-1});
   }
   fd=io.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
   const before=io.fstatSync(fd,{bigint:true});
   if(!before.isFile()||before.nlink!==1n||before.size>BigInt(maxBytes)||!sameInode(leaf,before))throw new Error('Unsafe source handle');
   const digest=createHash('sha256'),buffer=Buffer.alloc(65536);let offset=0;
   while(offset<Number(before.size)){const n=io.readSync(fd,buffer,0,Math.min(buffer.length,Number(before.size)-offset),offset);if(!n)throw new Error('Source changed');digest.update(buffer.subarray(0,n));offset+=n;}
   if(!stable(before,io.fstatSync(fd,{bigint:true})))throw new Error('Source changed');checkChain(root);
   for(const old of checkedPaths){const now=io.lstatSync(old.path,{bigint:true});if(now.isSymbolicLink()||!sameInode(old,now)||(old.directory?!now.isDirectory():!now.isFile()))throw new Error('Source path changed');}
   const currentSHA256=digest.digest('hex');
   return {fresh:currentSHA256===view.sourceSHA256,currentSHA256,method:'scoped_regular_file_hash_only',bodyReadIntoContext:false};
  }catch{return {fresh:false,reason:'source_stale_unsafe_or_unavailable',bodyReadIntoContext:false};}
  finally{if(fd!==undefined)try{io.closeSync(fd);}catch{}}
 };
}
