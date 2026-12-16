#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT,
  assert,
  isReleaseLineVersion,
  loadReleaseLine,
  loadReleaseLineForVersion,
  sourceCorePeerTarget,
} from "./config.mjs";

const CORE = "@full-self-browsing/concierge";

function run(command, arguments_, label) {
  const result = spawnSync(command, arguments_, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 180_000,
  });
  assert(
    result.error === undefined && result.signal === null && result.status === 0,
    "PROCESS",
    `${label} failed: ${result.error?.message ?? `${result.stdout}${result.stderr}`}`,
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
}

function readManifest(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function writeManifest(path, manifest) {
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function applyVersion() {
  const config = loadReleaseLine();
  const corePath = join(ROOT, config.packages[0].path, "package.json");
  const beforeCore = readManifest(corePath);
  const targets = new Set();
  for (const spec of config.packages.filter((entry) => entry.requiresCore)) {
    const path = join(ROOT, spec.path, "package.json");
    const manifest = readManifest(path);
    targets.add(sourceCorePeerTarget(manifest.peerDependencies?.[CORE], beforeCore.version));
  }
  assert(targets.size === 1, "VERSION_PEER", "all adapters must declare the same core peer transition");
  const [target] = targets;
  const releaseLine = target === null ? config.releaseLine : loadReleaseLineForVersion(target).releaseLine;

  run("pnpm", ["exec", "changeset", "version"], "Changesets version calculation");

  const manifests = config.packages.map((spec) => ({
    spec,
    path: join(ROOT, spec.path, "package.json"),
    manifest: readManifest(join(ROOT, spec.path, "package.json")),
  }));
  const version = manifests[0].manifest.version;
  assert(
    isReleaseLineVersion(version, releaseLine) &&
      (target === null || target === version) &&
      manifests.every((entry) => entry.manifest.version === version),
    "VERSION_SET",
    `Changesets did not produce one stable ${releaseLine} package set: ${manifests
      .map((entry) => `${entry.manifest.name}@${entry.manifest.version}`)
      .join(", ")}`,
  );

  let normalized = false;
  for (const entry of manifests.filter(({ spec }) => spec.requiresCore)) {
    if (entry.manifest.peerDependencies?.[CORE] !== "workspace:^") {
      entry.manifest.peerDependencies[CORE] = "workspace:^";
      writeManifest(entry.path, entry.manifest);
      normalized = true;
    }
  }
  if (normalized) {
    run(
      "pnpm",
      ["install", "--lockfile-only", "--ignore-scripts"],
      "normalize workspace peers in the lockfile",
    );
  }
  run(
    process.execPath,
    ["scripts/release/check.mjs", "release"],
    "validate versioned package set",
  );
}

function selfTest() {
  const config = loadReleaseLine();
  assert(
    sourceCorePeerTarget("workspace:^", config.initialVersion) === null,
    "SELF_TEST",
    "canonical peer failed",
  );
  assert(
    sourceCorePeerTarget("workspace:^0.4.0 || ^0.5.0", "0.4.0") === "0.5.0",
    "SELF_TEST",
    "bounded peer transition failed",
  );
  let offLineRejected = false;
  try {
    sourceCorePeerTarget("workspace:^0.4.0 || ^0.6.0", "0.4.0");
  } catch (error) {
    offLineRejected = String(error).includes("[VERSION_PEER]");
  }
  assert(
    offLineRejected,
    "SELF_TEST",
    "a transition targeting another release line was accepted",
  );
  let rejected = false;
  try {
    sourceCorePeerTarget("workspace:>=0.0.0", "0.4.0");
  } catch (error) {
    rejected = String(error).includes("[VERSION_PEER]");
  }
  assert(rejected, "SELF_TEST", "broad peer transition was accepted");
  process.stdout.write("release version self-test passed\n");
}

const command = process.argv[2];
if (command === "apply") applyVersion();
else if (command === "self-test") selfTest();
else throw new Error("usage: node scripts/release/version.mjs apply|self-test");
