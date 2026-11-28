#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolveLima, inspectLinuxKvm } from '../host-platform.mjs';
import { loadProjectProfile, renderProjectProfile } from '../project-profile.mjs';
import { renderProvisionScript } from '../project-provision.mjs';
import { renderConfig } from './vm-maintenance.mjs';
import { resolveStartupProject } from '../project-startup.mjs';
import { defaultBindingRoot } from '../project-binding.mjs';
import { getDriverAttestation } from '../driver-attestation.mjs';
import { inspectCoreBundle, verifyCoreSignature } from '../core-installation.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const vmCreateTimeout = 60 * 60 * 1000;
export function parseOptions(args) {
  const result = {};
  for (let i=0;i<args.length;i++) {
    const key=args[i];
    if (['--doctor','--prepare-only','--desktop','--resume','--help'].includes(key)) result[key.slice(2)]=true;
    else if (['--workspace','--id','--port'].includes(key) && args[i+1] && !args[i+1].startsWith('--')) result[key.slice(2)]=args[++i];
    else throw Error('Unknown or incomplete setup option: '+key);
  }
  return result;
}
export function platformTemplate(template, platform=process.platform, arch=process.arch) {
  if (!['darwin','linux'].includes(platform)) throw Error('On Windows, run setup inside Ubuntu WSL2. Native PowerShell is not supported.');
  if (!['arm64','x64'].includes(arch)) throw Error('Only ARM64 and x86-64 hosts are supported.');
  const arm=arch==='arm64';
  return template.replace('vmType: vz','vmType: '+(platform==='darwin'?'vz':'qemu'))
    .replace('arch: aarch64','arch: '+(arm?'aarch64':'x86_64'))
    .replace('ubuntu-26.04-server-cloudimg-arm64.img','ubuntu-26.04-server-cloudimg-'+(arm?'arm64':'amd64')+'.img')
    .replace('    arch: aarch64','    arch: '+(arm?'aarch64':'x86_64'))
    .replace('63a93bd5a8d76e33b15ceb5daa3657bd79be804748051ab178e643b0f5da22e7',arm?'63a93bd5a8d76e33b15ceb5daa3657bd79be804748051ab178e643b0f5da22e7':'8800651811af9a85465ad1d552add729947bb16488dddb4a9b5305a3d97332b2')
    .replace('  overVsock: true',platform==='darwin'?'  overVsock: true':'  overVsock: false');
}
function ownerFile(file, content) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  if (fs.existsSync(file)) {
    const info=fs.lstatSync(file);
    if (!info.isFile() || info.isSymbolicLink() || info.uid!==process.getuid() || (info.mode&0o077) || fs.readFileSync(file,'utf8')!==content) throw Error('Existing configuration differs or is unsafe: '+file);
    return;
  }
  fs.writeFileSync(file,content,{flag:'wx',mode:0o600});
}
function privateDirectory(directory) {
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const info=fs.lstatSync(directory);
  if (!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid()||(info.mode&0o077)) throw Error('Expected an owner-private directory: '+directory);
}
const json=value=>JSON.stringify(value,null,2)+'\n';
async function freePort(port) {
  await new Promise((resolve,reject)=>{
    const server=net.createServer();server.once('error',()=>reject(Error('Port is already in use: '+port)));
    server.listen(port,'127.0.0.1',()=>server.close(resolve));
  });
}
export async function main(args=process.argv.slice(2)) {
  const options=parseOptions(args);
  if (options.help) { console.log('Usage: npm run setup -- --workspace /absolute/repo --id my-project [--port 8820] [--desktop] [--prepare-only]\n       npm run doctor');return; }
  if (!['darwin','linux'].includes(process.platform)) throw Error('Use Ubuntu WSL2 on Windows. Run these commands in its Linux terminal.');
  if (Number(process.versions.node.split('.')[0])<22) throw Error('Install Node.js 22 or later.');
  if (process.getuid()===0) throw Error('Run setup as your regular user, not root.');
  const virtualization=process.platform==='linux'&&(options.doctor||!options['prepare-only'])?inspectLinuxKvm():null;
  if (virtualization?.warning) console.warn(virtualization.warning);
  const lima=resolveLima({required:!options['prepare-only']});
  const tools=['/usr/bin/ssh','/usr/bin/rsync','/usr/bin/python3'];
  if (options.doctor) {
    const missing=tools.filter(tool=>!fs.existsSync(tool));
    console.log(json({platform:process.platform,architecture:process.arch,node:process.version,lima,missingTools:missing,virtualization,desktopSupported:true,desktopModes:process.platform==='darwin'?['macos-native']:['linux-x11','windows-via-wsl2'],desktopEnabledByDefault:false}));
    if (missing.length) throw Error('Install the missing prerequisites listed above.');
    return;
  }
  if (!options.workspace || !options.id) throw Error('Both --workspace and --id are required. Use --help for examples.');
  if (!/^[a-z][a-z0-9-]{0,35}$/.test(options.id)) throw Error('Project ID must be lowercase, start with a letter, and contain at most 36 letters, digits or hyphens.');
  const workspace=fs.realpathSync(path.resolve(options.workspace));
  if (!fs.statSync(workspace).isDirectory()) throw Error('Workspace must be an existing project directory.');
  const port=Number(options.port??8820);
  if (!Number.isSafeInteger(port)||port<1024||port>65435) throw Error('Choose a port between 1024 and 65435.');
  const profile={schemaVersion:1,project:{id:options.id,label:options.id},paths:{workspace,stateRoot:path.join(os.homedir(),'.local/share/agentau-workbench/p',options.id)},references:null,
    runner:{driver:'lima',instance:'agentau-'+options.id,guestWorkspace:workspace,runtimeData:'/home/agentau/.local/share/'+options.id+'/data',controlRoot:'/home/agentau/.agentau-harness-control/processes'},
    ports:{uiHost:port,gatewayHost:port+1,gatewayGuest:8821,previewHost:port+100,previewGuest:4327},
    applicationEnvironment:{APP_DATA_DIR:'runtimeData',PORT:'previewGuestPort'},projectSyncExcludes:[],instructions:[],discoveryOmitDirectoryNames:[]};
  const profileFile=path.join(root,'.local/profiles',options.id+'.json');
  ownerFile(profileFile,json(profile));
  const loaded=loadProjectProfile(profileFile,{protectedRoots:[root,path.join(os.homedir(),'.local/share/agentau-workbench')]});
  if (options.desktop) {
    if (process.platform!=='darwin') {
      ownerFile(path.join(root,'.local/core-installation.json'),json({version:1,mode:'portable-desktop'}));
    } else {
    const app=path.join(root,'.runtime/AgentAU Computer.app');
    if (!fs.existsSync(app)) execFileSync(process.execPath,[path.join(root,'scripts/build-computer.mjs')],{stdio:'inherit'});
    const bundle=inspectCoreBundle(app),signature=verifyCoreSignature(app);
    ownerFile(path.join(root,'.local/core-installation.json'),json({version:1,applicationPath:app,executableSHA256:bundle.files.find(f=>f.path==='Contents/MacOS/agentau-computer').sha256,infoPlistSHA256:bundle.files.find(f=>f.path==='Contents/Info.plist').sha256,bundleInventorySHA256:bundle.sha256,signature}));
    }
  } else ownerFile(path.join(root,'.local/core-installation.json'),json({version:1,mode:'coding-only'}));
  const template=platformTemplate(fs.readFileSync(path.join(root,'scripts/vm-agentau.yaml'),'utf8'));
  const provision=renderProvisionScript(loaded.profile,fs.readFileSync(path.join(root,'scripts/vm-provision.sh'),'utf8'),fs.readFileSync(path.join(root,'scripts/provision-paths.py'),'utf8'));
  const configFile=path.join(root,'.local',options.id+'.yaml');
  ownerFile(configFile,renderConfig(template,provision));
  const selectedFile=path.join(root,'.local/selected-profile');
  if (fs.existsSync(selectedFile)) {
    const info=fs.lstatSync(selectedFile);
    if (!info.isFile()||info.isSymbolicLink()||info.uid!==process.getuid()||(info.mode&0o077)) throw Error('Unsafe selected-profile file.');
  }
  const selectedTemp=selectedFile+'.'+process.pid+'.tmp';
  fs.writeFileSync(selectedTemp,profileFile+'\n',{flag:'wx',mode:0o600});fs.renameSync(selectedTemp,selectedFile);
  console.log('Prepared project profile: '+profileFile);
  if (options['prepare-only']) { console.log('Prepared VM configuration without creating or starting a VM: '+configFile);return; }
  privateDirectory(profile.paths.stateRoot);
  privateDirectory(defaultBindingRoot(os.homedir()));
  privateDirectory(path.join(defaultBindingRoot(os.homedir()),'instances'));
  for (const tool of tools) if (!fs.existsSync(tool)) throw Error('Required prerequisite missing: '+tool);
  const env={...process.env,AGENTAU_LIMACTL:lima};
  const run=(argv,extra={})=>execFileSync(lima,argv,{env,encoding:'utf8',timeout:30000,...extra});
  const rows=run(['list','--json']).split('\n').filter(Boolean).map(line=>JSON.parse(line));
  const prior=rows.find(row=>row.name===profile.runner.instance);
  if (prior && !fs.existsSync(path.join(profile.paths.stateRoot,'project-binding.json'))) {
    if (!options.resume || prior.status!=='Running') throw Error('That VM already exists without this installation binding. Choose a fresh --id, or use --resume for your own running VM after a partial installation.');
    getDriverAttestation(loaded.profile);
  }
  if (!prior) {
    for (const value of [profile.ports.uiHost,profile.ports.gatewayHost,profile.ports.previewHost]) await freePort(value);
    run(['validate',configFile]);
    console.log('Creating dedicated VM '+profile.runner.instance+'. First-time preparation can take a while; allowing up to 60 minutes with Lima progress below.');
    try {
      run(['create','--name='+profile.runner.instance,'--tty=false',configFile],{stdio:'inherit',timeout:vmCreateTimeout});
    } catch (error) {
      if (error.code!=='ETIMEDOUT') throw error;
      throw Error('Creating '+profile.runner.instance+' exceeded 60 minutes. The profile and any partial VM were preserved. Inspect it with limactl list --json. If it is your own partial VM from this setup, start it with limactl start --tty=false '+profile.runner.instance+', then rerun the same setup command with --resume. Setup will verify its project marker before binding.',{cause:error});
    }
  }
  if (prior?.status!=='Running') run(['start','--tty=false',profile.runner.instance],{stdio:'inherit',timeout:1200000});
  resolveStartupProject({sourceRoot:root,environment:{AGENTAU_PROFILE:profileFile,AGENTAU_EXPECTED_PROFILE_SHA256:loaded.profileSHA256}});
  console.log('Verified dedicated VM and project binding. Start with: npm start');
  console.log('Workbench: http://127.0.0.1:'+port+' | Project preview: http://127.0.0.1:'+(port+100));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) main().catch(error=>{console.error(error.message);process.exitCode=1;});
