import { renderProjectProfile, DRIVER_VERSION } from './project-profile.mjs';
import { createHash } from 'node:crypto';
const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";

// Render a root provisioning script only; this module never runs it or creates
// a VM. The owner must review the selected dedicated instance before execution.
export function renderProvisionScript(raw, template, helperSource) {
  if (typeof helperSource !== 'string' || !helperSource.startsWith('#!/usr/bin/env python3\n') || Buffer.byteLength(helperSource) > 65536) throw Error('Provide the trusted bounded provision-path helper source');
  const project = renderProjectProfile(raw);
  const marker = { version: 1, driverVersion: DRIVER_VERSION, bindingSHA256: project.bindingSHA256,
    driverContractSHA256: project.driver.contractSHA256, instance: project.driver.instance,
    workspace: project.driver.guestWorkspace, guestUID: 501, guestHome: '/home/agentau', origin: 'new_profile' };
  const tokens = {
    '@AGENTAU_GATEWAY_GUEST_PORT@': String(project.tunnel.gatewayReverse.guestPort),
    '@AGENTAU_PREVIEW_GUEST_PORT@': String(project.preview.guestListenerPort),
  };
  let script = template;
  for (const [token, value] of Object.entries(tokens)) {
    if (!script.includes(token)) throw Error('The provisioning template is missing a required profile placeholder');
    script = script.replaceAll(token, value);
  }
  if (/@AGENTAU_[A-Z_]+@/.test(script)) throw Error('The provisioning template contains an unresolved profile placeholder');
  const encoded = Buffer.from(helperSource).toString('base64'), helperSHA = createHash('sha256').update(helperSource).digest('hex');
  const launch = "import base64,hashlib,sys;data=base64.b64decode(sys.argv.pop(1),validate=True);expected=sys.argv.pop(1);assert hashlib.sha256(data).hexdigest()==expected;exec(compile(data,'<trusted-provision-paths>','exec'))";
  const declarations = `AGENTAU_PROJECT_WORKSPACE=${quote(project.driver.guestWorkspace)}\nAGENTAU_PROJECT_RUNTIME_DATA=${quote(project.driver.runtimeData)}\nAGENTAU_PROJECT_CONTROL_ROOT=${quote(project.driver.controlRoot)}\nAGENTAU_PROJECT_MARKER=${quote(JSON.stringify(marker))}\nAGENTAU_PROVISION_HELPER_BASE64=${quote(encoded)}\nAGENTAU_PROVISION_HELPER_SHA256=${quote(helperSHA)}\ntrusted_project_paths() {\n  /usr/bin/python3 -I -S -c ${quote(launch)} "$AGENTAU_PROVISION_HELPER_BASE64" "$AGENTAU_PROVISION_HELPER_SHA256" "$@" --workspace "$AGENTAU_PROJECT_WORKSPACE" --runtime-data "$AGENTAU_PROJECT_RUNTIME_DATA" --control-root "$AGENTAU_PROJECT_CONTROL_ROOT" --expected-marker-json "$AGENTAU_PROJECT_MARKER"\n}\n`;
  return script.replace('#!/bin/bash\n', '#!/bin/bash\n' + declarations);
}
