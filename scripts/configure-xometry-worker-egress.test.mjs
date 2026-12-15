import { describe, expect, it } from "vitest";
import {
  buildWorkerEgressManifest,
  runCli,
} from "./configure-xometry-worker-egress.mjs";
import { OVD410_PRODUCTION_CONTRACT } from "./xometry-stable-egress-contract.mjs";

const EXPECTED = {
  project: OVD410_PRODUCTION_CONTRACT.project,
  region: OVD410_PRODUCTION_CONTRACT.region,
  service: OVD410_PRODUCTION_CONTRACT.service,
  serviceAccount: OVD410_PRODUCTION_CONTRACT.serviceAccount,
  network: OVD410_PRODUCTION_CONTRACT.network,
  subnet: OVD410_PRODUCTION_CONTRACT.subnet,
  vpcEgress: "all-traffic",
};

function currentService() {
  return {
    apiVersion: "serving.knative.dev/v1",
    kind: "Service",
    metadata: {
      name: EXPECTED.service,
      namespace: "123456789012",
      resourceVersion: "secret-server-version",
      uid: "server-uid",
      annotations: {
        "run.googleapis.com/ingress": "all",
        "run.googleapis.com/ingress-status": "all",
        "run.googleapis.com/operation-id": "operation-id",
        "run.googleapis.com/urls": "[\"https://service.example\"]",
      },
      labels: { "cloud.googleapis.com/location": EXPECTED.region },
    },
    spec: {
      template: {
        metadata: {
          name: "old-revision",
          annotations: {
            "autoscaling.knative.dev/minScale": "0",
            "autoscaling.knative.dev/maxScale": "1",
            "run.googleapis.com/cpu-throttling": "false",
            "run.googleapis.com/execution-environment": "gen2",
          },
        },
        spec: {
          containerConcurrency: 1,
          serviceAccountName: EXPECTED.serviceAccount,
          containers: [
            {
              image: `us-west1-docker.pkg.dev/synthetic/image@sha256:${"b".repeat(64)}`,
              env: [
                { name: "SUPABASE_URL", value: "https://synthetic.supabase.co" },
                { name: "WORKER_MODE", value: "live" },
                { name: "WORKER_LIVE_ADAPTERS", value: "xometry" },
                { name: "PLAYWRIGHT_CAPTURE_TRACE", value: "false" },
              ],
            },
          ],
        },
      },
      traffic: [{ latestRevision: true, percent: 100 }],
    },
    status: { latestReadyRevisionName: "old-revision" },
  };
}

function envValue(manifest, name) {
  return manifest.spec.template.spec.containers[0].env.find(
    (entry) => entry.name === name,
  )?.value;
}

function serviceWithLiveAdapters(value) {
  const service = currentService();
  service.spec.template.spec.containers[0].env.find(
    (entry) => entry.name === "WORKER_LIVE_ADAPTERS",
  ).value = value;
  return service;
}

describe("configuration-only worker egress manifest", () => {
  it("preserves the retained image while attaching bounded Direct VPC egress", () => {
    const manifest = buildWorkerEgressManifest(currentService(), EXPECTED);
    const annotations = manifest.spec.template.metadata.annotations;

    expect(manifest.spec.template.spec.containers[0].image).toBe(
      `us-west1-docker.pkg.dev/synthetic/image@sha256:${"b".repeat(64)}`,
    );
    expect(JSON.parse(annotations["run.googleapis.com/network-interfaces"])).toEqual([
      { network: EXPECTED.network, subnetwork: EXPECTED.subnet },
    ]);
    expect(annotations["run.googleapis.com/vpc-access-egress"]).toBe("all-traffic");
    expect(annotations["autoscaling.knative.dev/minScale"]).toBe("0");
    expect(annotations["autoscaling.knative.dev/maxScale"]).toBe("1");
    expect(manifest.spec.template.spec.containerConcurrency).toBe(1);
    expect(envValue(manifest, "WORKER_MODE")).toBe("live");
    expect(envValue(manifest, "WORKER_LIVE_ADAPTERS")).toBe("xometry");
    expect(envValue(manifest, "PLAYWRIGHT_CAPTURE_TRACE")).toBe("false");
    expect(manifest.metadata.resourceVersion).toBe("secret-server-version");
    expect(manifest.metadata).not.toHaveProperty("uid");
    expect(manifest).not.toHaveProperty("status");
    expect(manifest.spec.template.metadata).not.toHaveProperty("name");
    expect(manifest.metadata.annotations).not.toHaveProperty("run.googleapis.com/urls");
    expect(manifest.metadata.annotations["run.googleapis.com/ingress"]).toBe("all");
  });

  const liveAdapterContracts = [
    {
      name: "accepts Fictiv only alongside Xometry on the governed egress (OVD-673)",
      accepted: ["xometry,fictiv"],
      rejected: ["fictiv", "fictiv,xometry", "xometry,geomiq", ""],
    },
    {
      name: "accepts Quickparts only alongside Xometry, in canonical order, on the governed egress (OVD-674)",
      accepted: ["xometry,quickparts", "xometry,fictiv,quickparts"],
      rejected: ["quickparts", "quickparts,xometry", "xometry,quickparts,fictiv", "fictiv,quickparts"],
    },
    {
      name: "accepts Weerg only alongside Xometry, in canonical order, on the governed egress (OVD-675)",
      accepted: ["xometry,weerg", "xometry,quickparts,weerg", "xometry,fictiv,quickparts,weerg"],
      rejected: ["weerg", "weerg,xometry", "xometry,weerg,quickparts", "xometry,weerg,weerg", "quickparts,weerg"],
    },
    {
      name: "refuses OSH Cut on the governed egress even in canonical order (OVD-677 default-off)",
      accepted: [],
      rejected: ["xometry,oshcut", "xometry,fictiv,oshcut", "xometry,oshcut,quickparts,weerg", "oshcut", "oshcut,xometry", "xometry,quickparts,oshcut", "xometry,oshcut,oshcut"],
    },
  ];

  for (const contract of liveAdapterContracts) {
    it(contract.name, () => {
      for (const value of contract.accepted) {
        const manifest = buildWorkerEgressManifest(serviceWithLiveAdapters(value), EXPECTED);
        expect(envValue(manifest, "WORKER_LIVE_ADAPTERS")).toBe(value);
      }

      for (const value of contract.rejected) {
        expect(() => buildWorkerEgressManifest(serviceWithLiveAdapters(value), EXPECTED)).toThrow(
          "current service safety contract is invalid",
        );
      }
    });
  }

  describe("drain-mode worker capacity", () => {
    function serviceWithCapacity({ drain, cpuThrottling, concurrency }) {
      const service = currentService();
      const { spec, metadata } = service.spec.template;
      if (drain !== undefined) spec.containers[0].env.push({ name: "WORKER_DRAIN_ON_REQUEST", value: drain });
      if (cpuThrottling === undefined) delete metadata.annotations["run.googleapis.com/cpu-throttling"];
      else metadata.annotations["run.googleapis.com/cpu-throttling"] = cpuThrottling;
      spec.containerConcurrency = concurrency;
      return service;
    }

    it("accepts and preserves the drain-mode pairing when drain mode is on", () => {
      const manifest = buildWorkerEgressManifest(
        serviceWithCapacity({ drain: "on", cpuThrottling: "true", concurrency: 4 }),
        EXPECTED,
      );
      const annotations = manifest.spec.template.metadata.annotations;
      expect(manifest.spec.template.spec.containerConcurrency).toBe(4);
      expect(annotations["run.googleapis.com/cpu-throttling"]).toBe("true");
      expect(annotations["autoscaling.knative.dev/maxScale"]).toBe("1");
      expect(annotations["run.googleapis.com/vpc-access-egress"]).toBe("all-traffic");
      expect(envValue(manifest, "WORKER_DRAIN_ON_REQUEST")).toBe("on");
    });

    it("accepts and preserves the always-on pairing when drain mode is off", () => {
      const manifest = buildWorkerEgressManifest(
        serviceWithCapacity({ drain: "off", cpuThrottling: "false", concurrency: 1 }),
        EXPECTED,
      );
      expect(manifest.spec.template.spec.containerConcurrency).toBe(1);
      expect(manifest.spec.template.metadata.annotations["run.googleapis.com/cpu-throttling"]).toBe(
        "false",
      );
    });

    it.each([
      ["drain absent with the drain-mode pairing", undefined, "true", 4],
      ["drain off with the drain-mode pairing", "off", "true", 4],
      ["drain absent with concurrency four", undefined, "false", 4],
      ["drain absent with request-based CPU", undefined, "true", 1],
      ["a non-canonical drain value", "true", "true", 4],
      ["an upper-case drain value", "ON", "true", 4],
      ["drain on with always-on CPU", "on", "false", 4],
      ["drain on with concurrency one", "on", "true", 1],
      ["drain on with concurrency two", "on", "true", 2],
      ["drain on with concurrency eight", "on", "true", 8],
      ["drain on with the always-on pairing", "on", "false", 1],
      ["drain on with a missing CPU throttling annotation", "on", undefined, 4],
      ["drain off with a missing CPU throttling annotation", "off", undefined, 1],
    ])("rejects %s", (_, drain, cpuThrottling, concurrency) => {
      expect(() =>
        buildWorkerEgressManifest(serviceWithCapacity({ drain, cpuThrottling, concurrency }), EXPECTED),
      ).toThrow("current service safety contract is invalid");
    });

    it("rejects a duplicated drain flag", () => {
      const service = serviceWithCapacity({ drain: "on", cpuThrottling: "true", concurrency: 4 });
      service.spec.template.spec.containers[0].env.push({ name: "WORKER_DRAIN_ON_REQUEST", value: "on" });
      expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
        "current service safety contract is invalid",
      );
    });

    it.each([
      ["a secret-sourced drain flag", { valueFrom: { secretKeyRef: { name: "synthetic", key: "latest" } } }],
      ["a literal drain flag with a secret source", {
        value: "on",
        valueFrom: { secretKeyRef: { name: "synthetic", key: "latest" } },
      }],
    ])("does not treat %s as drain mode", (_, entry) => {
      const drainPairing = serviceWithCapacity({ cpuThrottling: "true", concurrency: 4 });
      drainPairing.spec.template.spec.containers[0].env.push({ name: "WORKER_DRAIN_ON_REQUEST", ...entry });
      expect(() => buildWorkerEgressManifest(drainPairing, EXPECTED)).toThrow(
        "current service safety contract is invalid",
      );
    });

    it.each([
      ["a different service account", (service) => {
        service.spec.template.spec.serviceAccountName = "other@synthetic.iam.gserviceaccount.com";
      }],
      ["maxScale two", (service) => {
        service.spec.template.metadata.annotations["autoscaling.knative.dev/maxScale"] = "2";
      }],
      ["minScale one", (service) => {
        service.spec.template.metadata.annotations["autoscaling.knative.dev/minScale"] = "1";
      }],
      ["a gen1 execution environment", (service) => {
        service.spec.template.metadata.annotations["run.googleapis.com/execution-environment"] = "gen1";
      }],
      ["unsupported live adapters", (service) => {
        service.spec.template.spec.containers[0].env.find(
          (entry) => entry.name === "WORKER_LIVE_ADAPTERS",
        ).value = "fictiv";
      }],
      ["trace capture enabled", (service) => {
        service.spec.template.spec.containers[0].env.find(
          (entry) => entry.name === "PLAYWRIGHT_CAPTURE_TRACE",
        ).value = "true";
      }],
      ["disabled invoker IAM", (service) => {
        service.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] = "true";
      }],
    ])("keeps rejecting %s in drain mode", (_, mutate) => {
      const service = serviceWithCapacity({ drain: "on", cpuThrottling: "true", concurrency: 4 });
      mutate(service);
      expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
        "current service safety contract is invalid",
      );
    });

    it("refuses invalid drain expectations in the CLI before replacing", async () => {
      const replaced = [];
      const output = { text: "", write(value) { this.text += value; } };
      const exitCode = await runCli({
        args: [],
        env: {
          GOOGLE_CLOUD_PROJECT: EXPECTED.project,
          CLOUD_RUN_REGION: EXPECTED.region,
          CLOUD_RUN_SERVICE_ACCOUNT: EXPECTED.serviceAccount,
          CLOUD_RUN_NETWORK: EXPECTED.network,
          CLOUD_RUN_SUBNET: EXPECTED.subnet,
          CLOUD_RUN_VPC_EGRESS: "all-traffic",
        },
        output,
        describeService: async () =>
          serviceWithCapacity({ drain: "on", cpuThrottling: "false", concurrency: 4 }),
        replaceService: async (manifest) => { replaced.push(manifest); },
      });
      expect(exitCode).toBe(1);
      expect(replaced).toEqual([]);
      expect(output.text).toContain("provider execution remains blocked");
    });
  });

  it("accepts an omitted minScale annotation and preserves the omission", () => {
    const service = currentService();
    delete service.spec.template.metadata.annotations[
      "autoscaling.knative.dev/minScale"
    ];

    const manifest = buildWorkerEgressManifest(service, EXPECTED);

    expect(manifest.spec.template.metadata.annotations).not.toHaveProperty(
      "autoscaling.knative.dev/minScale",
    );
    expect(
      manifest.spec.template.metadata.annotations["autoscaling.knative.dev/maxScale"],
    ).toBe("1");
    expect(manifest.spec.template.spec.containerConcurrency).toBe(1);
  });

  it("rejects a nonzero minScale annotation", () => {
    const service = currentService();
    service.spec.template.metadata.annotations["autoscaling.knative.dev/minScale"] = "1";

    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("accepts an explicit zero service-level minScale and preserves it", () => {
    const service = currentService();
    delete service.spec.template.metadata.annotations[
      "autoscaling.knative.dev/minScale"
    ];
    service.metadata.annotations["run.googleapis.com/minScale"] = "0";

    const manifest = buildWorkerEgressManifest(service, EXPECTED);

    expect(manifest.metadata.annotations["run.googleapis.com/minScale"]).toBe("0");
    expect(manifest.spec.template.metadata.annotations).not.toHaveProperty(
      "autoscaling.knative.dev/minScale",
    );
  });

  it("rejects a nonzero service-level minScale", () => {
    const service = currentService();
    delete service.spec.template.metadata.annotations[
      "autoscaling.knative.dev/minScale"
    ];
    service.metadata.annotations["run.googleapis.com/minScale"] = "1";

    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("accepts automatic service-level scaling without a manual instance count", () => {
    const service = currentService();
    delete service.spec.template.metadata.annotations[
      "autoscaling.knative.dev/minScale"
    ];
    service.metadata.annotations["run.googleapis.com/scalingMode"] = "automatic";

    const manifest = buildWorkerEgressManifest(service, EXPECTED);

    expect(manifest.metadata.annotations["run.googleapis.com/scalingMode"]).toBe(
      "automatic",
    );
    expect(manifest.metadata.annotations).not.toHaveProperty(
      "run.googleapis.com/manualInstanceCount",
    );
  });

  it("rejects manual scaling when minScale is omitted", () => {
    const service = currentService();
    delete service.spec.template.metadata.annotations[
      "autoscaling.knative.dev/minScale"
    ];
    service.metadata.annotations["run.googleapis.com/scalingMode"] = "manual";
    service.metadata.annotations["run.googleapis.com/manualInstanceCount"] = "1";

    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("rejects a stray manual instance count in automatic mode", () => {
    const service = currentService();
    service.metadata.annotations["run.googleapis.com/scalingMode"] = "automatic";
    service.metadata.annotations["run.googleapis.com/manualInstanceCount"] = "1";

    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("clears both Direct VPC annotations while preserving the same safety controls", () => {
    const service = currentService();
    service.spec.template.metadata.annotations[
      "run.googleapis.com/network-interfaces"
    ] = JSON.stringify([{ network: EXPECTED.network, subnetwork: EXPECTED.subnet }]);
    service.spec.template.metadata.annotations[
      "run.googleapis.com/vpc-access-egress"
    ] = "all-traffic";
    const manifest = buildWorkerEgressManifest(service, EXPECTED, {
      clearNetwork: true,
    });
    const annotations = manifest.spec.template.metadata.annotations;
    expect(annotations).not.toHaveProperty("run.googleapis.com/network-interfaces");
    expect(annotations).not.toHaveProperty("run.googleapis.com/vpc-access-egress");
    expect(manifest.spec.template.spec.containers[0].image).toContain("sha256:");
    expect(envValue(manifest, "WORKER_LIVE_ADAPTERS")).toBe("xometry");
  });

  it("refuses to turn an unsafe retained service into a live provider worker", () => {
    const service = currentService();
    service.spec.template.spec.containers[0].env.find(
      (entry) => entry.name === "WORKER_MODE",
    ).value = "simulate";
    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("refuses attachment when Cloud Run invoker IAM enforcement is disabled", () => {
    const service = currentService();
    service.metadata.annotations["run.googleapis.com/invoker-iam-disabled"] = "true";
    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service safety contract is invalid",
    );
  });

  it("requires the optimistic-concurrency version from the live service", () => {
    const service = currentService();
    delete service.metadata.resourceVersion;
    expect(() => buildWorkerEgressManifest(service, EXPECTED)).toThrow(
      "current service metadata is invalid",
    );
  });

  it("allows emergency detachment while preserving an otherwise drifted service", () => {
    const service = currentService();
    service.spec.template.spec.containers[0].env.find(
      (entry) => entry.name === "WORKER_MODE",
    ).value = "simulate";
    service.spec.template.metadata.annotations[
      "run.googleapis.com/network-interfaces"
    ] = JSON.stringify([{ network: EXPECTED.network, subnetwork: EXPECTED.subnet }]);
    const manifest = buildWorkerEgressManifest(service, EXPECTED, {
      clearNetwork: true,
    });
    expect(envValue(manifest, "WORKER_MODE")).toBe("simulate");
    expect(manifest.spec.template.metadata.annotations).not.toHaveProperty(
      "run.googleapis.com/network-interfaces",
    );
  });
});

describe("configuration-only worker egress CLI", () => {
  const env = {
    GOOGLE_CLOUD_PROJECT: EXPECTED.project,
    CLOUD_RUN_REGION: EXPECTED.region,
    SERVICE_NAME: EXPECTED.service,
    CLOUD_RUN_SERVICE_ACCOUNT: EXPECTED.serviceAccount,
    CLOUD_RUN_NETWORK: EXPECTED.network,
    CLOUD_RUN_SUBNET: EXPECTED.subnet,
    CLOUD_RUN_VPC_EGRESS: "all-traffic",
  };

  it("passes a retained-image manifest to the replace operation", async () => {
    let replaced = null;
    let output = "";
    const code = await runCli({
      args: [],
      env,
      output: { write: (value) => (output += value) },
      describeService: async () => currentService(),
      replaceService: async (manifest) => {
        replaced = manifest;
      },
    });
    expect(code).toBe(0);
    expect(replaced.spec.template.spec.containers[0].image).toContain("sha256:");
    expect(output).toBe(
      "Worker Direct VPC egress was configured with bounded controls preserved.\n",
    );
  });

  it("supports only the explicit clear-network rollback argument", async () => {
    let replaced = null;
    const code = await runCli({
      args: ["--clear-network"],
      env: {
        GOOGLE_CLOUD_PROJECT: EXPECTED.project,
        CLOUD_RUN_REGION: EXPECTED.region,
        SERVICE_NAME: EXPECTED.service,
        CLOUD_RUN_SERVICE_ACCOUNT: EXPECTED.serviceAccount,
      },
      output: { write: () => undefined },
      describeService: async () => currentService(),
      replaceService: async (manifest) => {
        replaced = manifest;
      },
    });
    expect(code).toBe(0);
    expect(replaced.spec.template.metadata.annotations).not.toHaveProperty(
      "run.googleapis.com/network-interfaces",
    );

    expect(
      await runCli({
        args: ["--unexpected"],
        env,
        output: { write: () => undefined },
      }),
    ).toBe(1);
  });

  it("fails closed without exposing cloud diagnostics", async () => {
    let output = "";
    const code = await runCli({
      args: [],
      env,
      output: { write: (value) => (output += value) },
      describeService: async () => {
        throw new Error("secret service metadata and 203.0.113.42");
      },
    });
    expect(code).toBe(1);
    expect(output).toBe(
      "Worker egress configuration failed; provider execution remains blocked.\n",
    );
  });

  it("reports an ambiguous outcome when replacement may have started", async () => {
    let output = "";
    const code = await runCli({
      args: [],
      env,
      output: { write: (value) => (output += value) },
      describeService: async () => currentService(),
      replaceService: async () => {
        throw new Error("client timeout after server acceptance");
      },
    });
    expect(code).toBe(1);
    expect(output).toBe(
      "Worker egress mutation outcome is unknown; run the stable-egress verifier before retrying.\n",
    );
  });
});
