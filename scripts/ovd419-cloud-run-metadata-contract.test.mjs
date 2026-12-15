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
  const templateMetadata = (cpuThrottling, overrides = {}) => ({
    labels: { "cloud.googleapis.com/location": "us-west1" },
    annotations: {
      ...routing,
      "autoscaling.knative.dev/maxScale": "1",
      "run.googleapis.com/cpu-throttling": cpuThrottling,
      "run.googleapis.com/execution-environment": "gen2",
      ...overrides,
    },
  });
  const withoutNetwork = (metadata) => {
    delete metadata.annotations["run.googleapis.com/network-interfaces"];
    return metadata;
  };

  it("pins always-on CPU by default and admits request-based CPU only in drain mode", () => {
    expect(() => validateOvd419ServiceTemplateMetadata(templateMetadata("false"))).not.toThrow();
    expect(() => validateOvd419ServiceTemplateMetadata(templateMetadata("true"), { drainMode: true }))
      .not.toThrow();
  });

  it.each([
    ["request-based CPU without drain mode", templateMetadata("true"), undefined],
    ["request-based CPU with drain mode off", templateMetadata("true"), { drainMode: false }],
    ["always-on CPU in drain mode", templateMetadata("false"), { drainMode: true }],
    ["a non-boolean drain mode", templateMetadata("true"), { drainMode: "on" }],
    ["maxScale two in drain mode",
      templateMetadata("true", { "autoscaling.knative.dev/maxScale": "2" }), { drainMode: true }],
    ["minScale one in drain mode",
      templateMetadata("true", { "autoscaling.knative.dev/minScale": "1" }), { drainMode: true }],
    ["gen1 in drain mode",
      templateMetadata("true", { "run.googleapis.com/execution-environment": "gen1" }), { drainMode: true }],
    ["a missing network in drain mode", withoutNetwork(templateMetadata("true")), { drainMode: true }],
  ])("rejects %s", (_, metadata, options) => {
    expect(() => validateOvd419ServiceTemplateMetadata(metadata, options))
      .toThrow(/^cloud_run_metadata_contract_rejected$/);
  });
});
