import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BROWSER_KEYS, validateBrowserContext } from './browser-observation-contract.mjs';

const roles = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'slider', 'spinbutton', 'treeitem']);
const inputs = new Set(['input', 'textarea', 'select']);
const protectedAutocomplete = new Set(['username', 'current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const positive = value => Number.isSafeInteger(value) && value > 0;
const fail = message => { throw Error(message); };
function closed(value, keys) {
  if (!plain(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) fail('Invalid owned control arguments');
}
function text(value, maximum = 512) {
  if (typeof value !== 'string' || value.includes('\0')) fail('Invalid owned control metadata');
  let result = value.slice(0, maximum).replace(/[\x00-\x1f\x7f]/g, ' ');
  while (Buffer.byteLength(result) > maximum) result = result.slice(0, -1);
  return result;
}

// CDP is private to the transport. No protocol method, node ID or expression is
// accepted from a tool call. Replies are bounded after CDP receives them.
export function createOwnedBrowserControls({ send, context, guard, input, origin, width, now = () => performance.now() }) {
  let current = null, revision = 0, lastTime = -Infinity;
  const invalidate = () => { current = null; revision++; };
  function clock() {
    const value = now();
    if (!Number.isFinite(value) || value < lastTime) { invalidate(); fail('Owned control clock is unavailable'); }
    lastTime = value; return value;
  }
  function work(sessionID, signal, started, epoch) {
    if (typeof sessionID !== 'string' || !sessionID || sessionID.length > 128) fail('Invalid owned control session');
    const deadline = clock() + 30000; let commands = 0;
    function check() {
      guard();
      if (signal?.aborted) fail('Owned control operation canceled');
      if (revision !== epoch) fail('Owned control observation was revoked');
      const time = clock();
      if (time >= deadline || time - started >= 60000) fail('A fresh owned control observation is required');
    }
    async function read(method, args) {
      check();
      if (++commands > 256) fail('Owned control command limit');
      let timer, abort;
      try {
        const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned control read deadline')), Math.max(1, Math.min(3000, deadline - clock(), 60000 - (clock() - started)))); });
        const canceled = new Promise((_, reject) => {
          if (signal) { abort = () => reject(Error('Owned control operation canceled')); signal.addEventListener('abort', abort, { once: true }); }
        });
        const result = await Promise.race([send(method, args), timeout, canceled]);
        check();
        if (!plain(result) || Buffer.byteLength(JSON.stringify(result)) > (method === 'Accessibility.getFullAXTree' ? 4194304 : 262144)) fail('Owned control response limit');
        return result;
      } catch (error) {
        check();
        if (['Owned control read deadline', 'Owned control response limit'].includes(error?.message)) throw error;
        fail('Owned control metadata is unavailable');
      } finally { clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); }
    }
    async function document() {
      check(); let timer, abort, value;
      try {
        value = await Promise.race([context(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned context read deadline')), Math.max(1, Math.min(3000, deadline - clock(), 60000 - (clock() - started)))); }),
          new Promise((_, reject) => { if (signal) { abort = () => reject(Error('Owned control operation canceled')); signal.addEventListener('abort', abort, { once: true }); } })]);
      } catch { check(); fail('Owned top document is unavailable'); }
      finally { clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); }
      check(); const frame = validateBrowserContext(value, origin, width); check();
      const { root } = await read('DOM.getDocument', { depth: 0, pierce: false });
      if (!plain(root) || root.nodeType !== 9 || !positive(root.backendNodeId) || root.documentURL !== frame.url || root.frameId && root.frameId !== frame.pageID) fail('Owned top document is unavailable');
      return { frame, backendNodeID: root.backendNodeId };
    }
    function axNode(value, backendNodeID) {
      if (!plain(value) || value.ignored !== false || !positive(value.backendDOMNodeId) || backendNodeID && value.backendDOMNodeId !== backendNodeID || typeof value.nodeId !== 'string' || value.nodeId.length > 128 || !roles.has(value.role?.value)) fail('Owned control accessibility metadata is unavailable');
      if (!Array.isArray(value.properties ?? []) || (value.properties ?? []).length > 64) fail('Owned control property limit');
      const properties = new Map(), propertyTypes = new Map();
      for (const item of value.properties ?? []) {
        if (!plain(item) || typeof item.name !== 'string' || properties.has(item.name)) fail('Invalid owned control properties');
        properties.set(item.name, item.value?.value); propertyTypes.set(item.name, item.value?.type);
      }
      const states = {};
      for (const key of ['disabled', 'readonly', 'focused', 'focusable', 'required', 'selected', 'expanded', 'pressed', 'checked']) {
        const item = properties.get(key);
        if (['checked', 'pressed'].includes(key) && item !== undefined) {
          if (propertyTypes.get(key) !== 'tristate' || !['true', 'false', 'mixed'].includes(item)) fail('Invalid owned control tristate');
          states[key] = item === 'mixed' ? 'mixed' : item === 'true';
        } else {
          if (item !== undefined && typeof item !== 'boolean') fail('Invalid owned control state');
          states[key] = item ?? false;
        }
      }
      return { node: value, properties, states };
    }
    async function geometry(backendNodeID) {
      const { quads } = await read('DOM.getContentQuads', { backendNodeId: backendNodeID });
      if (Array.isArray(quads) && quads.length === 0) fail('Owned control is outside the visible viewport');
      if (!Array.isArray(quads) || quads.length !== 1 || !Array.isArray(quads[0]) || quads[0].length !== 8 || quads[0].some(value => !Number.isFinite(value))) fail('Owned control geometry is unavailable');
      const quad = quads[0], xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]];
      const bounds = { x: Math.max(0, Math.min(...xs)), y: Math.max(0, Math.min(...ys)), right: Math.min(width, Math.max(...xs)), bottom: Math.min(900, Math.max(...ys)) };
      if (bounds.right - bounds.x < 2 || bounds.bottom - bounds.y < 2) fail('Owned control is outside the visible viewport');
      const point = { x: Math.floor((bounds.x + bounds.right) / 2), y: Math.floor((bounds.y + bounds.bottom) / 2) };
      return { quad, bounds, point };
    }
    async function target(backendNodeID, documentProof, observedGeometry) {
      const layout = observedGeometry ?? await geometry(backendNodeID);
      const partial = await read('Accessibility.getPartialAXTree', { backendNodeId: backendNodeID, fetchRelatives: false });
      if (!Array.isArray(partial.nodes) || partial.nodes.length > 8) fail('Owned control accessibility response limit');
      const matching = partial.nodes.filter(node => node.backendDOMNodeId === backendNodeID);
      if (matching.length !== 1) fail('Owned control no longer exists');
      const ax = axNode(matching[0], backendNodeID);
      if (ax.node.frameId && ax.node.frameId !== documentProof.frame.pageID) fail('Foreign frame control');
      const { node } = await read('DOM.describeNode', { backendNodeId: backendNodeID, depth: 0, pierce: false });
      if (!plain(node) || node.nodeType !== 1 || node.backendNodeId !== backendNodeID || typeof node.localName !== 'string' || node.localName.length > 64 || ['iframe', 'frame'].includes(node.localName) || node.frameId && node.frameId !== documentProof.frame.pageID) fail('Owned control DOM identity is unavailable');
      const attributes = node.attributes ?? [];
      if (!Array.isArray(attributes) || attributes.length > 128 || attributes.length % 2 || attributes.some(value => typeof value !== 'string' || value.length > 8192)) fail('Owned control attribute limit');
      const attrs = new Map();
      for (let i = 0; i < attributes.length; i += 2) {
        if (attrs.has(attributes[i])) fail('Duplicate owned control attribute');
        attrs.set(attributes[i], attributes[i + 1]);
      }
      const inputField = inputs.has(node.localName) || ['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider'].includes(ax.node.role.value) || ax.properties.get('editable') !== undefined;
      const inputType = node.localName === 'input' ? (attrs.get('type') ?? 'text').toLowerCase() : null;
      const password = inputType === 'password';
      const protectedField = password || (attrs.get('autocomplete') ?? '').toLowerCase().split(/\s+/).some(token => protectedAutocomplete.has(token));
      if (inputType === 'file' || inputType === 'hidden') fail('Unsupported owned input kind');
      ax.states.disabled ||= attrs.has('disabled'); ax.states.readonly ||= attrs.has('readonly');
      const editable = node.localName === 'textarea' || node.localName === 'input' && ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].includes(inputType) || ['plaintext', 'richtext'].includes(ax.properties.get('editable'));
      const values = [ax.node.value?.value, ax.properties.get('valuetext'), attrs.get('value')].filter(value => typeof value === 'string' && value.length);
      let name = text(ax.node.name?.value ?? '');
      if (protectedField) name = password ? '[password field]' : '[protected field]';
      const rawValue = ax.node.value?.value;
      if (inputField && rawValue !== undefined && typeof rawValue !== 'string' && typeof rawValue !== 'boolean' && !(typeof rawValue === 'number' && Number.isFinite(rawValue))) fail('Invalid owned control value');
      const valueText = rawValue === undefined ? null : text(String(rawValue), 2048);
      const value = protectedField ? '[masked]' : valueText;
      const { quad, bounds, point } = layout;
      const proof = { backendNodeID, axNodeID: ax.node.nodeId, role: ax.node.role.value, name, states: ax.states, bounds, quad, point, inputField, password, protectedField, editable, inputType, localName: node.localName, value, valueAvailable: rawValue !== undefined, valueTruncated: !protectedField && rawValue !== undefined && valueText !== String(rawValue), nameTruncated: !protectedField && name !== (ax.node.name?.value ?? ''),
        valueFingerprint: hash(values) };
      return proof;
    }
    async function hit(proof, documentProof) {
      const point = proof.point;
      const result = await read('DOM.getNodeForLocation', { x: point.x, y: point.y, includeUserAgentShadowDOM: false, ignorePointerEventsNone: false });
      if (result.frameId !== documentProof.frame.pageID || !positive(result.backendNodeId)) fail('Owned control is covered or in a foreign frame');
      if (proof.backendNodeID && result.backendNodeId !== proof.backendNodeID) {
        const ancestors = await read('Accessibility.getAXNodeAndAncestors', { backendNodeId: result.backendNodeId });
        if (!Array.isArray(ancestors.nodes) || ancestors.nodes.length > 32 || !ancestors.nodes.some(node => node.backendDOMNodeId === proof.backendNodeID && node.nodeId === proof.axNodeID && node.role?.value === proof.role) || ancestors.nodes.some(node => node.frameId && node.frameId !== documentProof.frame.pageID)) fail('Owned control is covered or was replaced');
      }
    }
    async function visibleText(node, documentProof) {
      if (!positive(node.backendDOMNodeId) || node.role?.value !== 'StaticText' || node.ignored !== false) return null;
      const name = text(node.name?.value ?? ''); if (!name) return null;
      const { quads } = await read('DOM.getContentQuads', { backendNodeId: node.backendDOMNodeId });
      if (!Array.isArray(quads) || quads.length > 8) fail('Owned visible text geometry limit');
      const visible = [];
      for (const quad of quads) {
        if (!Array.isArray(quad) || quad.length !== 8 || quad.some(value => !Number.isFinite(value))) fail('Invalid owned visible text geometry');
        const xs = [quad[0], quad[2], quad[4], quad[6]], ys = [quad[1], quad[3], quad[5], quad[7]];
        const bounds = { x: Math.max(0, Math.min(...xs)), y: Math.max(0, Math.min(...ys)), right: Math.min(width, Math.max(...xs)), bottom: Math.min(900, Math.max(...ys)) };
        if (bounds.right <= bounds.x || bounds.bottom <= bounds.y) continue;
        const result = await read('DOM.getNodeForLocation', { x: Math.floor((bounds.x + bounds.right) / 2), y: Math.floor((bounds.y + bounds.bottom) / 2), includeUserAgentShadowDOM: false, ignorePointerEventsNone: false });
        if (result.frameId !== documentProof.frame.pageID || !positive(result.backendNodeId)) continue;
        if (result.backendNodeId !== node.backendDOMNodeId) {
          const { nodes } = await read('Accessibility.getAXNodeAndAncestors', { backendNodeId: node.backendDOMNodeId });
          if (!Array.isArray(nodes) || nodes.length > 32 || nodes.some(item => item.frameId && item.frameId !== documentProof.frame.pageID) || !nodes.some(item => item.backendDOMNodeId === result.backendNodeId)) continue;
        }
        visible.push(bounds);
      }
      if (!visible.length) return null;
      return { text: name, truncated: name !== node.name.value, bounds: visible };
    }
    return { check, read, document, target, hit, visibleText, geometry, canScan: () => { check(); return commands < 240 && deadline - clock() > 8000; } };
  }
  return {
    invalidate,
    async observe({ sessionID, signal } = {}) {
      invalidate(); const started = clock(), epoch = revision, w = work(sessionID, signal, started, epoch);
      const document = await w.document();
      const root = (await w.read('Accessibility.getRootAXNode', { frameId: document.frame.pageID })).node;
      if (!plain(root) || typeof root.nodeId !== 'string' || root.frameId !== document.frame.pageID) fail('Owned top accessibility document is missing');
      let nodes, treeTruncated = false, controlTruncated = false, budgetTruncated = false;
      try { nodes = (await w.read('Accessibility.getFullAXTree', { frameId: document.frame.pageID, depth: 10 })).nodes; }
      catch (error) { if (error.message !== 'Owned control response limit') throw error; nodes = [root]; treeTruncated = true; }
      if (!Array.isArray(nodes)) fail('Invalid owned control tree');
      if (nodes.length > 4096) treeTruncated = true;
      const all = new Map();
      for (const node of nodes.slice(0, 4096)) {
        if (!plain(node) || typeof node.nodeId !== 'string' || node.nodeId.length > 128 || all.has(node.nodeId) || !Array.isArray(node.childIds ?? [])) fail('Invalid owned control tree');
        if ((node.childIds ?? []).length > 4096) treeTruncated = true;
        const childIds = (node.childIds ?? []).slice(0, 4096);
        if (childIds.some(id => typeof id !== 'string' || id.length > 128)) fail('Invalid owned control tree');
        all.set(node.nodeId, { ...node, childIds });
      }
      if (!all.has(root.nodeId)) { all.set(root.nodeId, { ...root, childIds: (root.childIds ?? []).slice(0, 4096) }); treeTruncated = true; }
      const queue = [{ id: root.nodeId, inputAncestor: false }], visited = new Set(), targets = new Map(), visibleText = []; let textBytes = 0, textTruncated = false;
      while (queue.length) {
        if (!w.canScan()) { budgetTruncated = true; break; }
        if (visited.size >= 4096) { treeTruncated = true; break; }
        const { id, inputAncestor } = queue.shift(); if (visited.has(id)) fail('Cyclic owned control tree'); visited.add(id);
        const node = all.get(id);
        if (!node) { treeTruncated = true; continue; }
        if (node.frameId && node.frameId !== document.frame.pageID || ['Iframe', 'iframe'].includes(node.role?.value)) continue;
        const valueSubtree = inputAncestor || ['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider'].includes(node.role?.value) || node.value !== undefined;
        queue.push(...(node.childIds ?? []).map(id => ({ id, inputAncestor: valueSubtree })));
        if (!inputAncestor && node.role?.value === 'StaticText') {
          if (visibleText.length >= 32 || textBytes >= 8192) textTruncated = true;
          else {
            const item = await w.visibleText(node, document);
            if (item) { const bytes = Buffer.byteLength(item.text); if (textBytes + bytes > 8192) textTruncated = true; else { visibleText.push(item); textBytes += bytes; } }
          }
        }
        if (node.ignored !== false || !roles.has(node.role?.value) || !positive(node.backendDOMNodeId)) continue;
        let proof;
        try { const layout = await w.geometry(node.backendDOMNodeId); proof = await w.target(node.backendDOMNodeId, document, layout); await w.hit(proof, document); }
        catch (error) {
          w.check();
          if (['Owned control is outside the visible viewport', 'Owned control is covered or in a foreign frame', 'Owned control is covered or was replaced', 'Unsupported owned input kind'].includes(error.message)) continue;
          if (['Owned control metadata is unavailable', 'Owned control response limit', 'Owned control geometry is unavailable'].includes(error.message)) { controlTruncated = true; continue; }
          throw error;
        }
        if ([...targets.values()].some(item => item.backendNodeID === proof.backendNodeID || item.axNodeID === proof.axNodeID)) continue;
        if (targets.size >= 32) { controlTruncated = true; break; }
        targets.set('control-' + randomBytes(12).toString('hex'), proof);
      }
      const final = await w.document(); if (!equal(document, final)) fail('Owned document changed during observation');
      const viewport = { role: 'viewport', name: 'Owned preview viewport', states: {}, bounds: { x: 0, y: 0, right: width, bottom: 900 }, point: { x: Math.floor(width / 2), y: 450 } };
      targets.set('control-' + randomBytes(12).toString('hex'), viewport);
      const observationID = randomUUID();
      let valueBytesRemaining = 16384, valueTruncated = false;
      const result = { observationID, source: 'owned_page_accessibility_and_DOM_bounds', documentSHA256: hash(document), width, height: 900, deviceScaleFactor: 1,
        targets: [...targets].map(([targetID, proof]) => {
          const value = !proof.protectedField && typeof proof.value === 'string' ? text(proof.value, valueBytesRemaining) : proof.value;
          const shortened = value !== proof.value; if (shortened) valueTruncated = true;
          if (!proof.protectedField && typeof value === 'string') valueBytesRemaining -= Buffer.byteLength(value);
          return { targetID, role: proof.role, name: proof.name, states: proof.states, bounds: proof.bounds,
            nameTruncated: proof.nameTruncated ?? false, ...(proof.inputField ? { value, valueAvailable: proof.valueAvailable, valueTruncated: proof.valueTruncated || shortened, valueMasked: proof.protectedField } : {}),
            allowedActions: proof.role === 'viewport' ? ['scroll'] : proof.states.disabled ? [] : ['click', 'scroll', ...(proof.editable && !proof.states.readonly ? ['type'] : []), ...(proof.states.focused ? ['key'] : [])] };
        }),
        visibleText, textTruncated, truncation: { tree: treeTruncated, controls: controlTruncated, budget: budgetTruncated, values: valueTruncated }, examinedAXNodes: visited.size,
        complete: !treeTruncated && !controlTruncated && !budgetTruncated && !valueTruncated && !textTruncated && !visibleText.some(item => item.truncated) && ![...targets.values()].some(item => item.nameTruncated || item.valueTruncated),
        protectedValuesMasked: true, untrustedPageText: true, leaseMaxAgeMs: 60000, oneUse: true, inputSubmitted: false };
      if (Buffer.byteLength(JSON.stringify(result)) > 65536) fail('Owned control projection limit');
      current = { sessionID, started, epoch, document, observationID, targets }; return result;
    },
    async act(args, { sessionID, signal } = {}) {
      const item = current; current = null; let dispatched = false;
      try {
        if (!item || item.sessionID !== sessionID) fail('A fresh same-session owned control observation is required');
        const optional = { click: [], type: ['text'], key: ['key'], scroll: ['deltaY'], reload: [] };
        if (!plain(args) || !Object.hasOwn(optional, args.action)) fail('Invalid owned control action');
        closed(args, ['action', 'observationID', ...(args.action === 'reload' ? [] : ['targetID']), ...optional[args.action]]);
        if (args.observationID !== item.observationID) fail('Owned control observation does not match');
        const w = work(sessionID, signal, item.started, item.epoch), document = await w.document();
        if (!equal(document, item.document)) fail('Owned control document changed');
        let proof;
        if (args.action !== 'reload') {
          proof = item.targets.get(args.targetID); if (!proof) fail('Unknown owned control target');
          if (proof.role === 'viewport') { if (args.action !== 'scroll') fail('Viewport target permits only scrolling'); }
          else {
            const fresh = await w.target(proof.backendNodeID, document);
            if (!equal(fresh, proof)) fail('Owned control state or bounds changed');
            if (proof.states.disabled) fail('Owned control is disabled');
          }
          await w.hit(proof, document);
        }
        if (args.action === 'type' && (!proof.editable || proof.states.readonly || typeof args.text !== 'string' || !args.text.length || args.text.length > 4096 || args.text.includes('\0'))) fail('Owned control typing is unavailable');
        if (args.action === 'key' && (!proof.states.focused || !BROWSER_KEYS.includes(args.key))) fail('Owned control must be focused for this key');
        if (args.action === 'scroll' && (!Number.isInteger(args.deltaY) || !args.deltaY || Math.abs(args.deltaY) > 1000)) fail('Owned control scroll is out of bounds');
        const final = await w.document(); if (!equal(final, document)) fail('Owned control document changed before input');
        w.check(); dispatched = args.action !== 'type';
        if (args.action === 'click') await input.click(proof.point.x, proof.point.y);
        if (args.action === 'scroll') await input.scroll(proof.point.x, proof.point.y, args.deltaY);
        if (args.action === 'reload') await input.reload();
        if (args.action === 'key') await input.key(args.key);
        if (args.action === 'type') {
          if (!proof.states.focused) { dispatched = true; await input.click(proof.point.x, proof.point.y); w.check(); }
          const focusedDocument = await w.document(); if (!equal(focusedDocument, document)) fail('Owned document changed after focus click');
          const focused = await w.target(proof.backendNodeID, document);
          const expectedFocus = { ...proof, states: { ...proof.states, focused: true } };
          if (!focused.states.focused || !equal(focused, expectedFocus)) fail('Owned control focus was not confirmed');
          await w.hit(focused, document);
          if (!equal(await w.document(), document)) fail('Owned document changed after focus click');
          w.check(); dispatched = true; await input.type(args.text);
        }
        return { dispatched: true, inputSubmitted: true, resultingUIUnverified: true, reobserveRequired: true };
      } catch (error) {
        if (dispatched) { const failure = Error('Owned browser input outcome is unknown; do not repeat it'); failure.outcomeUnknown = true; throw failure; }
        throw error;
      }
    },
  };
}
