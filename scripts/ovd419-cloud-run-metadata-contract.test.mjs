import { describe, expect, it } from "vitest";
import {
  validateOvd419ResourceAnnotations,
  validateOvd419ServiceTemplateMetadata,
} from "./ovd419-cloud-run-metadata-contract.mjs";
import { OVD410_PRODUCTION_CONTRACT as NETWORK } from "./xometry-stable-egress-contract.mjs";

const routing = {
  "run.googleapis.com/network-interfaces": JSON.stringify([{
    network: NETWORK.network, subnetwork: NETWORK.subnet,
  }]),
  "run.googleapis.com/vpc-access-egress": "all-traffic",
};

describe("Cloud Run resource annotation contract", () => {
  it("accepts the fixed network and server attribution only in the read-side mode", () => {
    expect(() => validateOvd419ResourceAnnotations({ ...routing }, { network: true })).not.toThrow();
    expect(() => validateOvd419ResourceAnnotations({ ...routing,
      "run.googleapis.com/creator": "TEST_ONLY_operator@example.invalid",
      "run.googleapis.com/lastModifier": "TEST_ONLY_operator@example.invalid",
    }, { network: true, allowServerAttribution: true })).not.toThrow();
  });

  it.each([
    ["server attribution without read-side mode", { ...routing,
      "run.googleapis.com/creator": "TEST_ONLY_operator@example.invalid" }, { network: true }],
    ["unknown server attribution", { ...routing,
      "run.googleapis.com/creator": "TEST_ONLY\noperator" }, { network: true, allowServerAttribution: true }],
    ["missing network", { "run.googleapis.com/vpc-access-egress": "all-traffic" }, { network: true }],
    ["wrong network", { ...routing,
      "run.googleapis.com/network-interfaces": JSON.stringify([{
        network: "other-network", subnetwork: NETWORK.subnet,
      }]) }, { network: true }],
    ["wrong egress", { ...routing, "run.googleapis.com/vpc-access-egress": "private-ranges-only" }, { network: true }],
  ])("rejects %s", (_, annotations, options) => {
    expect(() => validateOvd419ResourceAnnotations(annotations, options))
      .toThrow(/^cloud_run_metadata_contract_rejected$/);
  });
});

describe("Cloud Run service template metadata contract", () => {
  const template = (throttling) => ({ labels: {}, annotations: { ...routing,
    "autoscaling.knative.dev/maxScale": "1",
    "run.googleapis.com/cpu-throttling": throttling,
    "run.googleapis.com/execution-environment": "gen2" } });
  const rejected = /^cloud_run_metadata_contract_rejected$/;

  it("pins always-on CPU by default and request-based CPU in drain mode", () => {
    expect(() => validateOvd419ServiceTemplateMetadata(template("false"))).not.toThrow();
    expect(() => validateOvd419ServiceTemplateMetadata(template("false"), { drainMode: false })).not.toThrow();
    expect(() => validateOvd419ServiceTemplateMetadata(template("true"), { drainMode: true })).not.toThrow();
    expect(() => validateOvd419ServiceTemplateMetadata(template("true"))).toThrow(rejected);
    expect(() => validateOvd419ServiceTemplateMetadata(template("false"), { drainMode: true })).toThrow(rejected);
    expect(() => validateOvd419ServiceTemplateMetadata(template("TRUE"), { drainMode: true })).toThrow(rejected);
  });

  it("keeps the other template annotations pinned in drain mode", () => {
    for (const [key, item] of [["autoscaling.knative.dev/maxScale", "2"],
      ["run.googleapis.com/execution-environment", "gen1"],
      ["run.googleapis.com/vpc-access-egress", "private-ranges-only"]]) {
      const value = template("true"); value.annotations[key] = item;
      expect(() => validateOvd419ServiceTemplateMetadata(value, { drainMode: true })).toThrow(rejected);
    }
  });

  it.each([["on"], [1], [null], ["true"], [{}]])("rejects a non-boolean drain mode %j", (drainMode) => {
    expect(() => validateOvd419ServiceTemplateMetadata(template("false"), { drainMode })).toThrow(rejected);
    expect(() => validateOvd419ServiceTemplateMetadata(template("true"), { drainMode })).toThrow(rejected);
  });
});
