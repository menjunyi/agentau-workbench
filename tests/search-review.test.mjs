import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { searchFiles, searchText } from "../search.mjs";
import { renderProjectProfile } from "../project-profile.mjs";
const discovery = renderProjectProfile({ schemaVersion:1, project:{id:"legacy-search-fixture",label:"Legacy search fixture"}, paths:{workspace:"/synthetic/code",stateRoot:"/synthetic/state"}, references:null, runner:{driver:"lima",instance:"legacy-search-fixture",guestWorkspace:"/synthetic/code",runtimeData:"/home/agentau/.local/share/legacy-search-fixture/data",controlRoot:"/home/agentau/.agentau-harness-control/legacy-search-fixture"}, ports:{uiHost:15020,gatewayHost:15021,gatewayGuest:15121,previewHost:15027,previewGuest:15127}, applicationEnvironment:{APP_DATA_DIR:"runtimeData",PORT:"previewGuestPort"},projectSyncExcludes:[],discoveryOmitDirectoryNames:["data","uploads"],instructions:[] }).discovery;
const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentau-search-")),
  ),
  outside = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentau-search-outside-")),
  );
fs.mkdirSync(path.join(root, "src"));
fs.mkdirSync(path.join(root, "data"));
fs.writeFileSync(
  path.join(root, "src/app.js"),
  "function renderFacts(){\n return showDetail();\n}\nfunction showDetail(){ return renderFacts(); }\nCafé title\n",
);
fs.writeFileSync(path.join(root, "data/private.txt"), "renderFacts");
fs.writeFileSync(path.join(outside, "hidden.txt"), "renderFacts");
fs.symlinkSync(path.join(outside, "hidden.txt"), path.join(root, "escape.txt"));
try {
  await test("literal source search returns precise lines and context without following symlinks or runtime data", () => {
    const r = searchText(root, { query: "renderFacts" }, discovery);
    assert.deepEqual(
      r.matches.map((x) => x.line),
      [1, 4],
    );
    assert.equal(r.matches[0].context[1].line, 2);
    assert.equal(r.skipped.links, 1);
    assert.equal(searchText(root, { query: "Café" }).matches[0].line, 5);
    assert.equal(searchText(root, { query: ".*" }).matches.length, 0);
  });
  await test("source search marks truncation and rejects paths outside its configured scope", () => {
    assert.equal(
      searchText(root, { query: "renderFacts", max_results: 1 }, discovery).truncated,
      true,
    );
    assert.equal(
      searchFiles(root, { name_contains: "app.js" }).matches.length,
      1,
    );
    assert.throws(
      () => searchText(root, { path: outside, query: "renderFacts" }),
      /outside/,
    );
    assert.throws(
      () => searchText(root, { path: "escape.txt", query: "renderFacts" }),
      /symlink/,
    );
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
}
