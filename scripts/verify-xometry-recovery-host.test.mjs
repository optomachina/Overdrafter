import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OVD410_RECOVERY_HOST_CONTRACT } from "./xometry-recovery-host-contract.mjs";
import {
  OVD420_RECOVERY_EGRESS_CONTRACT,
  parseRecoveryEgressPolicy,
  sha256Hex,
} from "./ovd420-recovery-egress-contract.mjs";
import {
  collectRecoveryHostEvidence,
  collectRecoveryStartupStatus,
  evaluateRecoveryHostEvidence,
  evaluateRecoveryStartupStatus,
  runCli,
  validateRecoveryHostExpectations,
} from "./verify-xometry-recovery-host.mjs";

const RECOVERY_EGRESS_POLICY_SOURCE = JSON.stringify({
  version: OVD420_RECOVERY_EGRESS_CONTRACT.policyVersion,
  hostnames: ["api.xometry.com", "www.xometry.com"],
});
const RECOVERY_EGRESS_POLICY = parseRecoveryEgressPolicy(
  RECOVERY_EGRESS_POLICY_SOURCE,
);

const EXPECTED = {
  contractId: "synthetic-recovery-v1",
  project: "synthetic-project",
  region: "us-west1",
  zone: "us-west1-b",
  network: "xometry-egress",
  subnet: "xometry-egress-us-west1",
  subnetRange: "10.81.0.0/26",
  router: "xometry-egress-router",
  nat: "xometry-egress-nat",
  address: "xometry-egress-address",
  addressId: "1234567890123456789",
  service: "overdrafter-cad-worker",
  job: "overdrafter-xometry-auth-probe",
  serviceAccount: "worker@synthetic-project.iam.gserviceaccount.com",
  instance: "overdrafter-xometry-auth-recovery",
  machineType: "n2-standard-2",
  bootDiskType: "pd-balanced",
  preemptible: false,
  provisioningModel: "STANDARD",
  instanceTerminationAction: null,
  hostLicense: "ubuntu-2404-lts",
  recoveryServiceAccount: "recovery@synthetic-project.iam.gserviceaccount.com",
  artifactRepository: "worker-images",
  recoveryRole: "roles/artifactregistry.reader",
  firewallRule: "overdrafter-xometry-auth-recovery-iap",
  networkTag: "overdrafter-xometry-auth-recovery",
  iapSourceRange: "35.235.240.0/20",
  iapService: "iap.googleapis.com",
  startupScript: "scripts/ovd410-recovery-host-startup.sh",
  startupStatusPath: OVD410_RECOVERY_HOST_CONTRACT.startupStatusPath,
  startupStages: OVD410_RECOVERY_HOST_CONTRACT.startupStages,
  recoveryEgressContractId: OVD420_RECOVERY_EGRESS_CONTRACT.contractId,
  recoveryEgressPolicyVersion: OVD420_RECOVERY_EGRESS_CONTRACT.policyVersion,
  recoveryEgressNetwork: OVD420_RECOVERY_EGRESS_CONTRACT.network,
  recoveryEgressSubnet: OVD420_RECOVERY_EGRESS_CONTRACT.subnet,
  recoveryEgressGateway: OVD420_RECOVERY_EGRESS_CONTRACT.gateway,
  recoveryEgressBridge: OVD420_RECOVERY_EGRESS_CONTRACT.bridge,
  recoveryEgressControlScript: "scripts/ovd420-recovery-egress-control.sh",
  recoveryEgressControlPath: "/usr/local/sbin/ovd420-recovery-egress-control",
  recoveryEgressControlOwnerUid: 0,
  recoveryEgressControlOwnerGid: 0,
  recoveryEgressControlMode: "700",
  recoveryEgressControlMetadataKey: "ovd420-recovery-egress-control",
  recoveryEgressPolicyMetadataKey: "ovd420-recovery-egress-policy",
  recoveryEgressEvidencePath: "/run/ovd420-recovery-egress/evidence.json",
  recoveryEgressPolicySha256: RECOVERY_EGRESS_POLICY.digest,
  snapshotAccessPhase: "granted",
};

function resource(type, name, project = EXPECTED.project) {
  return `https://www.googleapis.com/compute/v1/projects/${project}/${type}/${name}`;
}

function networkAnnotations(expectations) {
  return {
    "run.googleapis.com/network-interfaces": JSON.stringify([
      { network: expectations.network, subnetwork: expectations.subnet },
    ]),
    "run.googleapis.com/vpc-access-egress": "all-traffic",
  };
}

function compliantStable(expectations, retainedImage) {
  const annotations = networkAnnotations(expectations);
  const service = {
    metadata: { name: expectations.service, resourceVersion: "service-version-1"},
    spec: {
      traffic: [{ latestRevision: true, percent: 100 }],
      template: {
        metadata: {
          annotations: {
            ...annotations,
            "autoscaling.knative.dev/maxScale": "1",
            "run.googleapis.com/cpu-throttling": "false",
          },
        },
        spec: {
          containerConcurrency: 1,
          serviceAccountName: expectations.serviceAccount,
          containers: [
            {
              image: retainedImage,
              env: [
                { name: "WORKER_MODE", value: "live" },
                { name: "WORKER_LIVE_ADAPTERS", value: "xometry" },
                { name: "PLAYWRIGHT_CAPTURE_TRACE", value: "false" },
                { name: "XOMETRY_BROWSER_ENGINE", value: "camoufox" },
                { name: "XOMETRY_PROFILE_SNAPSHOT_BUCKET", value: "private-bucket"},
                { name: "XOMETRY_PROFILE_SNAPSHOT_OBJECT", value: "profiles/production.tgz"},
                { name: "XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES", value: "268435456"},
              ],
            },
          ],
        },
      },
    },
    status: {
      latestCreatedRevisionName: "ready-revision",
      latestReadyRevisionName: "ready-revision",
      traffic: [
        { latestRevision: true, percent: 100, revisionName: "ready-revision" },
      ],
    },
  };
  const job = {
    metadata: { name: expectations.job, resourceVersion: "job-version-1", uid: "job-uid", generation: 7 },
    spec: {
      template: {
        metadata: { annotations },
        spec: {
          taskCount: 1,
          parallelism: 1,
          template: {
            spec: {
              maxRetries: 0,
              serviceAccountName: expectations.serviceAccount,
              containers: [
                {
                  image: retainedImage,
                  command: ["node"],
                  args: ["dist/tools/probeXometryProfileAuth.js"],
                  env: [
                    { name: "WORKER_MODE", value: "simulate" },
                    { name: "WORKER_TEMP_DIR", value: "/root/.cache/overdrafter-worker"},
                    { name: "XOMETRY_BROWSER_ENGINE", value: "camoufox" },
                    { name: "XOMETRY_PROFILE_SNAPSHOT_BUCKET", value: "private-bucket"},
                    { name: "XOMETRY_PROFILE_SNAPSHOT_OBJECT", value: "profiles/production.tgz"},
                    { name: "XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES", value: "268435456"},
                    { name: "PLAYWRIGHT_HEADLESS", value: "true" },
                    { name: "PLAYWRIGHT_BROWSER_TIMEOUT_MS", value: "45000" },
                    { name: "PLAYWRIGHT_DISABLE_SANDBOX", value: "true" },
                    { name: "PLAYWRIGHT_DISABLE_DEV_SHM_USAGE", value: "true" },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  };
  const router = {
    name: expectations.router,
    network: resource("global/networks", expectations.network, expectations.project),
    region: resource("regions", expectations.region, expectations.project),
    fingerprint: "router-fingerprint-1",
  };
  const nat = {
    name: expectations.nat,
    natIpAllocateOption: "MANUAL_ONLY",
    natIps: [
      resource(
        `regions/${expectations.region}/addresses`,
        expectations.address,
        expectations.project,
      ),
    ],
    sourceSubnetworkIpRangesToNat: "LIST_OF_SUBNETWORKS",
    subnetworks: [
      {
        name: resource(
          `regions/${expectations.region}/subnetworks`,
          expectations.subnet,
          expectations.project,
        ),
        sourceIpRangesToNat: ["ALL_IP_RANGES"],
      },
    ],
    logConfig: { enable: true, filter: "ERRORS_ONLY" },
  };
  return {
    service,
    job,
    iamPolicy: { bindings: [] },
    jobIamPolicy: { bindings: [] },
    projectIamPolicy: { etag: "project-policy-1", bindings: [] },
    network: {
      name: expectations.network,
      autoCreateSubnetworks: false,
      routingConfig: { routingMode: "REGIONAL" },
      subnetworks: [
        resource(
          `regions/${expectations.region}/subnetworks`,
          expectations.subnet,
          expectations.project,
        ),
      ],
    },
    subnet: {
      name: expectations.subnet,
      network: resource("global/networks", expectations.network, expectations.project),
      region: resource("regions", expectations.region, expectations.project),
      ipCidrRange: expectations.subnetRange,
      privateIpGoogleAccess: true,
      purpose: "PRIVATE",
      stackType: "IPV4_ONLY",
    },
    router,
    nat,
    address: {
      id: expectations.addressId,
      name: expectations.address,
      addressType: "EXTERNAL",
      ipVersion: "IPV4",
      networkTier: "PREMIUM",
      status: "IN_USE",
      region: resource("regions", expectations.region, expectations.project),
    },
    routes: [
      {
        name: "default-route",
        network: resource("global/networks", expectations.network, expectations.project),
        destRange: "0.0.0.0/0",
        priority: 1000,
        nextHopGateway: resource("global/gateways", "default-internet-gateway", expectations.project),
      },
      {
        name: "subnet-route",
        network: resource("global/networks", expectations.network, expectations.project),
        destRange: expectations.subnetRange,
        priority: 0,
        nextHopNetwork: resource("global/networks", expectations.network, expectations.project),
      },
    ],
    policyBasedRoutes: [],
    natMappings: [
      {
        instanceName: resource(
          `zones/${expectations.zone}/instances`,
          expectations.instance,
          expectations.project,
        ),
      },
    ],
    jobExecutions: [],
    confirmService: structuredClone(service),
    confirmJob: structuredClone(job),
    confirmRouter: structuredClone(router),
    confirmNat: structuredClone(nat),
  };
}

function compliantEvidence(expectations = EXPECTED) {
  const retainedImage = `${expectations.region}-docker.pkg.dev/${expectations.project}/${expectations.artifactRepository}/worker@sha256:${"c".repeat(64)}`;
  const startupScriptSource = "#!/usr/bin/env bash\nprintf 'ready'\n";
  const recoveryEgressControlSource =
    "#!/usr/bin/env bash\nprintf 'controlled'\n";
  const recoveryEgressIdentity = {
    contractId: expectations.recoveryEgressContractId,
    digest: RECOVERY_EGRESS_POLICY.digest,
  };
  const recoveryEgressRuntime = {
    schema: OVD420_RECOVERY_EGRESS_CONTRACT.evidenceSchema,
    contractId: expectations.recoveryEgressContractId,
    policyDigest: RECOVERY_EGRESS_POLICY.digest,
    hostnames: [...RECOVERY_EGRESS_POLICY.hostnames],
    topology: {
      network: expectations.recoveryEgressNetwork,
      subnet: expectations.recoveryEgressSubnet,
      gateway: expectations.recoveryEgressGateway,
      bridge: expectations.recoveryEgressBridge,
    },
    services: { dns: "healthy", gateway: "healthy", browser: "absent" },
    listeners: {
      dnsTcp: {
        host: expectations.recoveryEgressGateway,
        protocol: "tcp",
        port: 53,
      },
      dnsUdp: {
        host: expectations.recoveryEgressGateway,
        protocol: "udp",
        port: 53,
      },
      tls: {
        host: expectations.recoveryEgressGateway,
        protocol: "tcp",
        port: 443,
      },
    },
    firewall: {
      dockerUserDefaultDeny: true,
      browserNetworkRestricted: true,
    },
    policyIdentities: {
      classifier: { ...recoveryEgressIdentity },
      fullRecovery: { ...recoveryEgressIdentity },
    },
  };
  const instance = {
    id: "instance-id-1",
    name: expectations.instance,
    zone: resource("zones", expectations.zone, expectations.project),
    machineType: resource(
      `zones/${expectations.zone}/machineTypes`,
      expectations.machineType,
      expectations.project,
    ),
    status: "RUNNING",
    canIpForward: false,
    deletionProtection: false,
    tags: { items: [expectations.networkTag] },
    labels: {
      "ovd410-purpose": "xometry-auth-recovery",
      "ovd410-contract": "recovery-host-v1",
    },
    networkInterfaces: [
      {
        network: resource("global/networks", expectations.network, expectations.project),
        subnetwork: resource(
          `regions/${expectations.region}/subnetworks`,
          expectations.subnet,
          expectations.project,
        ),
        stackType: "IPV4_ONLY",
      },
    ],
    metadata: {
      fingerprint: "metadata-fingerprint-1",
      items: [
        { key: "enable-oslogin", value: "TRUE" },
        { key: "block-project-ssh-keys", value: "TRUE" },
        { key: "serial-port-enable", value: "FALSE" },
        { key: "ovd410-worker-image", value: retainedImage },
        { key: expectations.recoveryEgressControlMetadataKey,
          value: recoveryEgressControlSource,
        },
        {
          key: expectations.recoveryEgressPolicyMetadataKey,
          value: RECOVERY_EGRESS_POLICY_SOURCE,
        },
        { key: "startup-script", value: startupScriptSource },
      ],
    },
    fingerprint: "instance-fingerprint-1",
    shieldedInstanceConfig: {
      enableSecureBoot: true,
      enableVtpm: true,
      enableIntegrityMonitoring: true,
    },
    scheduling: {
      automaticRestart: false,
      onHostMaintenance: "TERMINATE",
      preemptible: false,
      provisioningModel: "STANDARD",
    },
    disks: [
      {
        boot: true,
        autoDelete: true,
        mode: "READ_WRITE",
        source: resource(`zones/${expectations.zone}/disks`, expectations.instance, expectations.project),
        licenses: [resource("global/licenses", expectations.hostLicense, "ubuntu-os-cloud")],
      },
    ],
    serviceAccounts: [
      {
        email: expectations.recoveryServiceAccount,
        scopes: ["https://www.googleapis.com/auth/cloud-platform"],
      },
    ],
  };
  const firewall = {
    id: "firewall-id-1",
    name: expectations.firewallRule,
    network: resource("global/networks", expectations.network, expectations.project),
    direction: "INGRESS",
    disabled: false,
    priority: 1000,
    sourceRanges: [expectations.iapSourceRange],
    allowed: [{ IPProtocol: "tcp", ports: ["22"] }],
    targetTags: [expectations.networkTag],
    fingerprint: "firewall-fingerprint-1",
  };
  const instanceInventory = [
    {
      name: expectations.instance,
      zone: instance.zone,
      status: instance.status,
      networkInterfaces: structuredClone(instance.networkInterfaces),
    },
  ];
  const firewallInventory = [structuredClone(firewall)];
  const serviceAccountPolicy = { etag: "service-account-policy-1", bindings: []};
  const artifactRepositoryPolicy = {
    etag: "artifact-repository-policy-1",
    bindings: [
      {
        role: expectations.recoveryRole,
        members: [`serviceAccount:${expectations.recoveryServiceAccount}`],
      },
    ],
  };
  const snapshotBucketPolicy = {
    etag: "snapshot-bucket-policy-1",
    bindings: [
      {
        role: "roles/storage.objectUser",
        members: [`serviceAccount:${expectations.serviceAccount}`],
      },
    ],
  };
  const projectMetadata = { projectNumber: "123456789012" };
  const snapshotBucketMetadata = {
    projectNumber: projectMetadata.projectNumber,
    iamConfiguration: {
      publicAccessPrevention: "enforced",
      uniformBucketLevelAccess: { enabled: true },
    },
    versioning: { enabled: true },
    lifecycle: { rule: [{ action: { type: "Delete" } }] },
  };
  const iapService = [{ config: { name: expectations.iapService }, state: "ENABLED" }];
  const startupStatus = { stage: "ready", exitCode: 0 };
  const bootDisk = {
    name: expectations.instance,
    type: resource(`zones/${expectations.zone}/diskTypes`, expectations.bootDiskType, expectations.project),
    sizeGb: "20",
    users: [resource(`zones/${expectations.zone}/instances`, expectations.instance, expectations.project)],
  };
  const evidence = {
    stable: compliantStable(expectations, retainedImage),
    instance,
    confirmInstance: structuredClone(instance),
    bootDisk: structuredClone(bootDisk),
    confirmBootDisk: structuredClone(bootDisk),
    instanceInventory,
    confirmInstanceInventory: structuredClone(instanceInventory),
    firewall,
    confirmFirewall: structuredClone(firewall),
    firewallInventory,
    confirmFirewallInventory: structuredClone(firewallInventory),
    serviceAccountPolicy,
    confirmServiceAccountPolicy: structuredClone(serviceAccountPolicy),
    artifactRepositoryPolicy,
    confirmArtifactRepositoryPolicy: structuredClone(artifactRepositoryPolicy),
    snapshotBucketPolicy,
    confirmSnapshotBucketPolicy: structuredClone(snapshotBucketPolicy),
    projectMetadata,
    confirmProjectMetadata: structuredClone(projectMetadata),
    snapshotBucketMetadata,
    confirmSnapshotBucketMetadata: structuredClone(snapshotBucketMetadata),
    iapService,
    confirmIapService: structuredClone(iapService),
    startupStatus,
    confirmStartupStatus: structuredClone(startupStatus),
    confirmProjectIamPolicy: structuredClone(
      compliantStable(expectations, retainedImage).projectIamPolicy,
    ),
    startupScriptSource,
    recoveryEgressControlSource,
    recoveryEgressControlAttestation: {
      sha256: sha256Hex(recoveryEgressControlSource),
      ownerUid: expectations.recoveryEgressControlOwnerUid,
      ownerGid: expectations.recoveryEgressControlOwnerGid,
      mode: expectations.recoveryEgressControlMode,
      size: Buffer.byteLength(recoveryEgressControlSource, "utf8"),
    },
    recoveryEgressRuntime,
    confirmRecoveryEgressRuntime: structuredClone(recoveryEgressRuntime),
  };
  evidence.confirmRecoveryEgressControlAttestation = structuredClone(
    evidence.recoveryEgressControlAttestation,
  );
  return evidence;
}

function productionEnv() {
  return {
    GOOGLE_CLOUD_PROJECT: OVD410_RECOVERY_HOST_CONTRACT.project,
    CLOUD_RUN_REGION: OVD410_RECOVERY_HOST_CONTRACT.region,
    CLOUD_RUN_NETWORK: OVD410_RECOVERY_HOST_CONTRACT.network,
    CLOUD_RUN_SUBNET: OVD410_RECOVERY_HOST_CONTRACT.subnet,
    CLOUD_RUN_SUBNET_RANGE: OVD410_RECOVERY_HOST_CONTRACT.subnetRange,
    CLOUD_RUN_ROUTER: OVD410_RECOVERY_HOST_CONTRACT.router,
    CLOUD_RUN_NAT: OVD410_RECOVERY_HOST_CONTRACT.nat,
    CLOUD_RUN_NAT_ADDRESS: OVD410_RECOVERY_HOST_CONTRACT.address,
    CLOUD_RUN_NAT_ADDRESS_ID: OVD410_RECOVERY_HOST_CONTRACT.addressId,
    CLOUD_RUN_SERVICE_ACCOUNT: OVD410_RECOVERY_HOST_CONTRACT.serviceAccount,
    OVD420_RECOVERY_EGRESS_POLICY_SHA256: RECOVERY_EGRESS_POLICY.digest,
  };
}

describe("recovery-host evidence", () => {
  it("accepts the exact private recovery host and exclusive fixed-NAT mapping", () => {
    expect(validateRecoveryHostExpectations(EXPECTED)).toBe(true);
    expect(evaluateRecoveryHostEvidence(compliantEvidence(), EXPECTED)).toEqual({
      ok: true,
      invalid: false,
      failures: [],
    },
    );
  });

  it("rejects malformed recovery-egress policy metadata", () => {
    const evidence = compliantEvidence();
    const policyItem = evidence.instance.metadata.items.find(
      (item) => item.key === EXPECTED.recoveryEgressPolicyMetadataKey,
    );
    policyItem.value = '{"version":1,"hostnames":["*.xometry.com"]}';
    evidence.confirmInstance = structuredClone(evidence.instance);

    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_egress_policy_invalid",
    );
  });

  it("rejects metadata and runtime that self-approve a different policy digest", () => {
    const evidence = compliantEvidence();
    const untrustedPolicySource = JSON.stringify({
      version: OVD420_RECOVERY_EGRESS_CONTRACT.policyVersion,
      hostnames: ["different.example"],
    });
    const untrustedPolicy = parseRecoveryEgressPolicy(untrustedPolicySource);
    const policyItem = evidence.instance.metadata.items.find(
      (item) => item.key === EXPECTED.recoveryEgressPolicyMetadataKey,
    );
    policyItem.value = untrustedPolicySource;
    evidence.confirmInstance = structuredClone(evidence.instance);
    evidence.recoveryEgressRuntime.policyDigest = untrustedPolicy.digest;
    evidence.recoveryEgressRuntime.hostnames = [...untrustedPolicy.hostnames];
    for (const identity of Object.values(
      evidence.recoveryEgressRuntime.policyIdentities,
    )) {
      identity.digest = untrustedPolicy.digest;
    }
    evidence.confirmRecoveryEgressRuntime = structuredClone(
      evidence.recoveryEgressRuntime,
    );

    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_egress_policy_digest_mismatch",
        "recovery_egress_runtime_policy_digest_mismatch",
      ]),
    );
  });

  it("rejects installed recovery-egress control ownership, mode, or digest drift", () => {
    const evidence = compliantEvidence();
    evidence.recoveryEgressControlAttestation.sha256 = "d".repeat(64);
    evidence.recoveryEgressControlAttestation.ownerUid = 1000;
    evidence.recoveryEgressControlAttestation.mode = "755";
    evidence.confirmRecoveryEgressControlAttestation = structuredClone(
      evidence.recoveryEgressControlAttestation,
    );

    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_egress_control_owner_mismatch",
        "recovery_egress_control_mode_mismatch",
        "recovery_egress_control_local_digest_mismatch",
        "recovery_egress_control_metadata_digest_mismatch",
      ]),
    );
  });

  it("rejects an installed recovery-egress control that changes during collection", () => {
    const evidence = compliantEvidence();
    evidence.confirmRecoveryEgressControlAttestation.sha256 = "e".repeat(64);

    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_egress_control_changed_during_collection",
    );
  });

  it("rejects recovery-egress control source or runtime drift", () => {
    const evidence = compliantEvidence();
    const controlItem = evidence.instance.metadata.items.find(
      (item) => item.key === EXPECTED.recoveryEgressControlMetadataKey,
    );
    controlItem.value = "#!/usr/bin/env bash\nexit 0\n";
    evidence.confirmInstance = structuredClone(evidence.instance);
    evidence.recoveryEgressRuntime.firewall.browserNetworkRestricted = false;

    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_egress_control_source_mismatch",
        "recovery_egress_firewall_not_default_deny",
        "recovery_egress_changed_during_collection",
      ]),
    );
  });

  it("rejects an external address on the recovery host", () => {
    const evidence = compliantEvidence();
    evidence.instance.networkInterfaces[0].accessConfigs = [{ name: "external" }];
    evidence.confirmInstance = structuredClone(evidence.instance);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_instance_external_address_present",
    );
  });

  it("rejects external IPv6 and alias ranges on the recovery host", () => {
    const evidence = compliantEvidence();
    evidence.instance.networkInterfaces[0].ipv6AccessConfigs = [{ name: "external-v6" }];
    evidence.instance.networkInterfaces[0].aliasIpRanges = [{ ipCidrRange: "10.81.0.2/32" }];
    evidence.confirmInstance = structuredClone(evidence.instance);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_instance_external_ipv6_present",
        "recovery_instance_alias_range_present",
      ]),
    );
  });

  it("rejects image drift from the retained production worker", () => {
    const evidence = compliantEvidence();
    evidence.instance.metadata.items.find(
      (item) => item.key === "ovd410-worker-image",
    ).value = `us-west1-docker.pkg.dev/synthetic/other@sha256:${"d".repeat(64)}`;
    evidence.confirmInstance = structuredClone(evidence.instance);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_instance_worker_image_mismatch",
    );
  });

  it("rejects an immutable worker image from a different repository", () => {
    const evidence = compliantEvidence();
    const image = `${EXPECTED.region}-docker.pkg.dev/${EXPECTED.project}/other/worker@sha256:${"d".repeat(64)}`;
    evidence.stable.service.spec.template.spec.containers[0].image = image;
    evidence.stable.job.spec.template.spec.template.spec.containers[0].image = image;
    evidence.stable.confirmService = structuredClone(evidence.stable.service);
    evidence.stable.confirmJob = structuredClone(evidence.stable.job);
    evidence.instance.metadata.items.find(
      (item) => item.key === "ovd410-worker-image",
    ).value = image;
    evidence.confirmInstance = structuredClone(evidence.instance);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_instance_worker_repository_mismatch",
    );
  });

  it("rejects broad firewall sources or browser-display ports", () => {
    const evidence = compliantEvidence();
    evidence.firewall.sourceRanges = ["0.0.0.0/0"];
    evidence.firewall.allowed[0].ports.push("6080");
    evidence.confirmFirewall = structuredClone(evidence.firewall);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_firewall_source_not_iap_only",
        "recovery_firewall_port_scope_invalid",
      ]),
    );
  });

  it("rejects recovery credentials broader than artifact read", () => {
    const evidence = compliantEvidence();
    evidence.artifactRepositoryPolicy.bindings.push({
      role: "roles/artifactregistry.writer",
      members: [`serviceAccount:${EXPECTED.recoveryServiceAccount}`],
    });
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_service_account_repository_role_scope_invalid",
    );
  });

  it("rejects public artifact repository access", () => {
    const evidence = compliantEvidence();
    evidence.artifactRepositoryPolicy.bindings.push({
      role: "roles/artifactregistry.reader",
      members: ["allUsers"],
    });
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_artifact_repository_public_principal_present",
    );
  });

  it("rejects recovery access to the snapshot bucket", () => {
    const evidence = compliantEvidence();
    evidence.snapshotBucketPolicy.bindings.push({
      role: "roles/storage.objectViewer",
      members: [`serviceAccount:${EXPECTED.recoveryServiceAccount}`],
    });
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_service_account_snapshot_access_present",
    );
  });

  it("accepts complete worker snapshot-role absence in the explicit revoked phase", () => {
    const evidence = compliantEvidence();
    evidence.snapshotBucketPolicy.bindings = [];
    evidence.confirmSnapshotBucketPolicy.bindings = [];
    const expectations = { ...EXPECTED, snapshotAccessPhase: "revoked" };
    expect(evaluateRecoveryHostEvidence(evidence, expectations)).toEqual({
      ok: true,
      invalid: false,
      failures: [],
    });
  });

  it("rejects a retained worker snapshot role in the revoked phase", () => {
    const expectations = { ...EXPECTED, snapshotAccessPhase: "revoked" };
    expect(evaluateRecoveryHostEvidence(compliantEvidence(), expectations).failures).toContain(
      "recovery_worker_snapshot_role_present_after_revocation",
    );
  });

  it("rejects missing snapshot-bucket controls", () => {
    const evidence = compliantEvidence();
    evidence.snapshotBucketMetadata.versioning.enabled = false;
    evidence.confirmSnapshotBucketMetadata = structuredClone(
      evidence.snapshotBucketMetadata,
    );
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_snapshot_versioning_disabled",
    );
  });

  it("rejects competing hosts or firewall rules on the governed network", () => {
    const evidence = compliantEvidence();
    evidence.instanceInventory.push({
      name: "unexpected-instance",
      zone: evidence.instance.zone,
      networkInterfaces: structuredClone(evidence.instance.networkInterfaces),
    });
    evidence.confirmInstanceInventory = structuredClone(evidence.instanceInventory);
    evidence.firewallInventory.push({
      name: "unexpected-firewall",
      network: evidence.firewall.network,
    });
    evidence.confirmFirewallInventory = structuredClone(evidence.firewallInventory);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toEqual(
      expect.arrayContaining([
        "recovery_instance_inventory_not_exclusive",
        "recovery_firewall_inventory_not_exclusive",
      ]),
    );
  });

  it("rejects a competing NAT mapping", () => {
    const evidence = compliantEvidence();
    evidence.stable.natMappings.push({ instanceName: "unexpected-instance" });
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_nat_mapping_not_exclusive",
    );
  });

  it("rejects an unavailable IAP tunnel service", () => {
    const evidence = compliantEvidence();
    evidence.iapService = [];
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "recovery_iap_service_not_enabled",
    );
  });

  it("preserves stable-egress failures while the host exists", () => {
    const evidence = compliantEvidence();
    evidence.stable.service.spec.template.metadata.annotations[
      "run.googleapis.com/vpc-access-egress"
    ] = "private-ranges-only";
    evidence.stable.confirmService = structuredClone(evidence.stable.service);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(
      "stable_service_egress_not_all_traffic",
    );
  });

  it.each([
    ["network count", (evidence) => { evidence.instance.networkInterfaces = []; }, "recovery_instance_network_interface_count_invalid"],
    ["network", (evidence) => { evidence.instance.networkInterfaces[0].network = "wrong-network"; }, "recovery_instance_network_mismatch"],
    ["subnet", (evidence) => { evidence.instance.networkInterfaces[0].subnetwork = "wrong-subnet"; }, "recovery_instance_subnet_mismatch"],
    ["IPv4 stack", (evidence) => { delete evidence.instance.networkInterfaces[0].stackType; }, "recovery_instance_not_ipv4_only"],
    ["metadata shape", (evidence) => { evidence.instance.metadata.items.push({ key: "ssh-keys", value: "unexpected" }); }, "recovery_instance_metadata_scope_invalid"],
    ["OS Login", (evidence) => { evidence.instance.metadata.items.find((item) => item.key === "enable-oslogin").value = "FALSE"; }, "recovery_instance_os_login_disabled"],
    ["project keys", (evidence) => { evidence.instance.metadata.items.find((item) => item.key === "block-project-ssh-keys").value = "FALSE"; }, "recovery_instance_project_ssh_keys_not_blocked"],
    ["serial port", (evidence) => { evidence.instance.metadata.items.find((item) => item.key === "serial-port-enable").value = "TRUE"; }, "recovery_instance_serial_port_not_disabled"],
    ["startup script", (evidence) => { evidence.instance.metadata.items.find((item) => item.key === "startup-script").value += "\nchanged"; }, "recovery_instance_startup_script_mismatch"],
    ["instance name", (evidence) => { evidence.instance.name = "wrong-instance"; }, "recovery_instance_name_mismatch"],
    ["instance zone", (evidence) => { evidence.instance.zone = "zones/us-west1-c"; }, "recovery_instance_zone_mismatch"],
    ["machine type", (evidence) => { evidence.instance.machineType = "machineTypes/n2-standard-4"; }, "recovery_instance_machine_type_mismatch"],
    ["running state", (evidence) => { evidence.instance.status = "STOPPED"; }, "recovery_instance_not_running"],
    ["IP forwarding", (evidence) => { evidence.instance.canIpForward = true; }, "recovery_instance_ip_forwarding_enabled"],
    ["deletion protection", (evidence) => { evidence.instance.deletionProtection = true; }, "recovery_instance_deletion_protection_enabled"],
    ["network tag", (evidence) => { evidence.instance.tags.items = ["wrong-tag"]; }, "recovery_instance_network_tag_mismatch"],
    ["labels", (evidence) => { evidence.instance.labels.extra = "value"; }, "recovery_instance_labels_mismatch"],
    ["accelerator", (evidence) => { evidence.instance.guestAccelerators = [{ acceleratorCount: 1 }]; }, "recovery_instance_accelerator_present"],
    ["resource policy", (evidence) => { evidence.instance.resourcePolicies = ["unexpected-policy"]; }, "recovery_instance_resource_policy_present"],
    ["Shielded VM", (evidence) => { evidence.instance.shieldedInstanceConfig.enableSecureBoot = false; }, "recovery_instance_shielded_controls_invalid"],
    ["confidential runtime", (evidence) => { evidence.instance.confidentialInstanceConfig = { enableConfidentialCompute: true }; }, "recovery_instance_unexpected_confidential_runtime"],
    ["automatic restart", (evidence) => { evidence.instance.scheduling.automaticRestart = true; }, "recovery_instance_scheduling_invalid"],
    ["preemptibility", (evidence) => { evidence.instance.scheduling.preemptible = true; }, "recovery_instance_scheduling_invalid"],
    ["provisioning model", (evidence) => { evidence.instance.scheduling.provisioningModel = "SPOT"; }, "recovery_instance_scheduling_invalid"],
    ["preemption action", (evidence) => { evidence.instance.scheduling.instanceTerminationAction = "STOP"; }, "recovery_instance_scheduling_invalid"],
    ["boot disk", (evidence) => { evidence.instance.disks[0].autoDelete = false; }, "recovery_instance_boot_disk_invalid"],
    ["service account", (evidence) => { evidence.instance.serviceAccounts[0].email = "other@synthetic-project.iam.gserviceaccount.com"; }, "recovery_instance_service_account_invalid"],
    ["firewall name", (evidence) => { evidence.firewall.name = "wrong-firewall"; }, "recovery_firewall_name_mismatch"],
    ["firewall network", (evidence) => { evidence.firewall.network = "wrong-network"; }, "recovery_firewall_network_mismatch"],
    ["firewall control", (evidence) => { evidence.firewall.disabled = true; }, "recovery_firewall_control_invalid"],
    ["firewall target", (evidence) => { evidence.firewall.targetTags = ["wrong-tag"]; }, "recovery_firewall_target_mismatch"],
    ["firewall extra scope", (evidence) => { evidence.firewall.sourceTags = ["unexpected-source"]; }, "recovery_firewall_unexpected_scope_present"],
    ["project role", (evidence) => { evidence.stable.projectIamPolicy.bindings.push({ role: "roles/viewer", members: [`serviceAccount:${EXPECTED.recoveryServiceAccount}`] }); }, "recovery_service_account_project_role_present"],
    ["service-account impersonation", (evidence) => { evidence.serviceAccountPolicy.bindings = [{ role: "roles/iam.serviceAccountTokenCreator", members: ["user:operator@example.com"] }]; }, "recovery_service_account_impersonation_binding_present"],
    ["bucket policy", (evidence) => { evidence.snapshotBucketPolicy.bindings = "invalid"; }, "recovery_snapshot_bucket_iam_policy_invalid"],
    ["worker snapshot role", (evidence) => { evidence.snapshotBucketPolicy.bindings[0].role = "roles/storage.objectAdmin"; }, "recovery_worker_snapshot_role_scope_invalid"],
    ["instance inventory", (evidence) => { evidence.instanceInventory = null; }, "recovery_instance_inventory_invalid"],
    ["firewall inventory", (evidence) => { evidence.firewallInventory = null; }, "recovery_firewall_inventory_invalid"],
  ])("rejects %s drift", (_label, mutate, failure) => {
    const evidence = compliantEvidence();
    mutate(evidence);
    expect(evaluateRecoveryHostEvidence(evidence, EXPECTED).failures).toContain(failure);
  });
});

describe("recovery-host CLI", () => {
  it("passes only the fixed production contract", async () => {
    const output = { value: "", write(chunk) { this.value += chunk; } };
    const code = await runCli({
      env: productionEnv(),
      output,
      collectEvidence: async (expectations) => compliantEvidence(expectations),
    });
    expect(code).toBe(0);
    expect(output.value).toContain("Recovery-host verification passed");
  });

  it("prints only the sanitized startup status and classifies readiness", async () => {
    for (const [status, expectedCode, expectedOutput] of [
      [{ stage: "ready", exitCode: 0 }, 0, "stage=ready exit=0\n"],
      [{ stage: "image-pull", exitCode: 0 }, 1, "stage=image-pull exit=0\n"],
      [{ stage: "image-pull", exitCode: 17 }, 1, "stage=image-pull exit=17\n"],
      [
        { stage: "egress-resolution", exitCode: 1 },
        1,
        "stage=egress-resolution exit=1\n",
      ],
    ]) {
      const output = { value: "", write(chunk) { this.value += chunk; } };
      const code = await runCli({
        args: ["--startup-status"],
        env: productionEnv(),
        output,
        collectStartupStatus: async () => status,
      });
      expect(code).toBe(expectedCode);
      expect(output.value).toBe(expectedOutput);
    }
  });

  it("redacts startup transport failures and rejects untrusted status shapes", async () => {
    const transportOutput = {
      value: "",
      write(chunk) {
        this.value += chunk;
      },
    };
    const transportCode = await runCli({
      args: ["--startup-status"],
      env: productionEnv(),
      output: transportOutput,
      collectStartupStatus: async () => {
        throw new Error("secret raw ssh output");
      },
    });
    expect(transportCode).toBe(2);
    expect(transportOutput.value).toBe(
      "Recovery-host startup status unavailable; failing closed.\n",
    );
    expect(transportOutput.value).not.toContain("secret");

    for (const status of [
      { stage: "unknown", exitCode: 0 },
      { stage: "ready", exitCode: "0" },
      { stage: "ready", exitCode: 0.5 },
      { stage: "ready", exitCode: -1 },
      { stage: "ready", exitCode: 256 },
      { stage: "ready", exitCode: 0, raw: "unexpected" },
      "not-json",
      null,
    ]) {
      const output = { value: "", write(chunk) { this.value += chunk; } };
      const code = await runCli({
        args: ["--startup-status"],
        env: productionEnv(),
        output,
        collectStartupStatus: async () => status,
      });
      expect(code).toBe(2);
      expect(output.value).toBe(
        "Recovery-host startup status is invalid; failing closed.\n",
      );
    }
  });

  it("accepts only the allowlisted capacity-fallback zones for startup status", async () => {
    for (const [zone, expectedCode] of [
      ["us-west1-a", 0],
      ["us-west1-c", 0],
      ["us-west2-a", 2],
      ["us-west1-z", 2],
    ]) {
      let seenZone;
      const output = { value: "", write(chunk) { this.value += chunk; } };
      const code = await runCli({
        args: ["--startup-status"],
        env: { ...productionEnv(), XOMETRY_RECOVERY_ZONE: zone },
        output,
        collectStartupStatus: async (expectations) => {
          seenZone = expectations.zone;
          return { stage: "ready", exitCode: 0 };
        },
      });
      expect(code).toBe(expectedCode);
      if (expectedCode === 0) expect(seenZone).toBe(zone);
      else expect(seenZone).toBeUndefined();
    }
  });

  it("rejects recovery-host expectations outside the fallback zone allowlist", () => {
    expect(validateRecoveryHostExpectations({ ...EXPECTED, zone: "us-west1-c" })).toBe(true);
    expect(validateRecoveryHostExpectations({ ...EXPECTED, zone: "us-west1-z" })).toBe(false);
  });

  it("runs the full verifier for an allowlisted fallback zone and rejects others", async () => {
    for (const [zone, collects] of [["us-west1-c", true], ["us-west2-a", false]]) {
      let seen;
      const output = { value: "", write(chunk) { this.value += chunk; } };
      await runCli({
        args: [],
        env: { ...productionEnv(), XOMETRY_RECOVERY_ZONE: zone },
        output,
        collectEvidence: async (expectations) => { seen = expectations.zone; throw new Error("stop"); },
      });
      if (collects) {
        expect(seen).toBe(zone);
        expect(output.value).not.toContain("configuration is invalid");
      } else {
        expect(seen).toBeUndefined();
        expect(output.value).toContain("configuration is invalid");
      }
    }
  });

  it("accepts n4-standard-2 only with a hyperdisk-balanced boot disk", () => {
    const n4 = { ...EXPECTED, machineType: "n4-standard-2", bootDiskType: "hyperdisk-balanced" };
    expect(validateRecoveryHostExpectations(n4)).toBe(true);
    expect(evaluateRecoveryHostEvidence(compliantEvidence(n4), n4).failures).toEqual([]);
    expect(validateRecoveryHostExpectations({ ...n4, bootDiskType: "pd-balanced" })).toBe(false);
    expect(validateRecoveryHostExpectations({ ...EXPECTED, bootDiskType: "hyperdisk-balanced" })).toBe(false);
    for (const machineType of ["e2-standard-2", "n4-standard-4", "n2-standard-4"]) {
      expect(validateRecoveryHostExpectations({ ...EXPECTED, machineType })).toBe(false);
    }
    const wrongDisk = compliantEvidence(n4);
    wrongDisk.bootDisk.type = wrongDisk.bootDisk.type.replace("hyperdisk-balanced", "pd-balanced");
    wrongDisk.confirmBootDisk = structuredClone(wrongDisk.bootDisk);
    expect(evaluateRecoveryHostEvidence(wrongDisk, n4).failures).toContain(
      "recovery_instance_boot_disk_hardware_invalid",
    );
    const bigDisk = compliantEvidence();
    bigDisk.bootDisk.sizeGb = "50";
    bigDisk.confirmBootDisk = structuredClone(bigDisk.bootDisk);
    expect(evaluateRecoveryHostEvidence(bigDisk, EXPECTED).failures).toContain(
      "recovery_instance_boot_disk_hardware_invalid",
    );
    const gpu = compliantEvidence(n4);
    gpu.instance.guestAccelerators = [{ acceleratorCount: 1 }];
    gpu.confirmInstance = structuredClone(gpu.instance);
    expect(evaluateRecoveryHostEvidence(gpu, n4).failures).toContain(
      "recovery_instance_accelerator_present",
    );
  });

  it("selects the machine type from the environment only from the hardware allowlist", async () => {
    for (const [machineType, collects] of [["n4-standard-2", true], ["e2-standard-2", false]]) {
      let seen;
      const output = { value: "", write(chunk) { this.value += chunk; } };
      await runCli({
        args: [],
        env: { ...productionEnv(), XOMETRY_RECOVERY_MACHINE_TYPE: machineType },
        output,
        collectEvidence: async (expectations) => { seen = expectations; throw new Error("stop"); },
      });
      if (collects) {
        expect(seen.machineType).toBe("n4-standard-2");
        expect(seen.bootDiskType).toBe("hyperdisk-balanced");
      } else {
        expect(seen).toBeUndefined();
        expect(output.value).toContain("configuration is invalid");
      }
      const statusOutput = { value: "", write(chunk) { this.value += chunk; } };
      const code = await runCli({
        args: ["--startup-status"],
        env: { ...productionEnv(), XOMETRY_RECOVERY_MACHINE_TYPE: machineType },
        output: statusOutput,
        collectStartupStatus: async () => ({ stage: "ready", exitCode: 0 }),
      });
      expect(code).toBe(collects ? 0 : 2);
    }
  });

  it("fails before collection when one fixed name drifts", async () => {
    let collected = false;
    const output = { value: "", write(chunk) { this.value += chunk; } };
    const code = await runCli({
      env: { ...productionEnv(), CLOUD_RUN_SUBNET: "different-subnet" },
      output,
      collectEvidence: async () => {
        collected = true;
        return compliantEvidence(OVD410_RECOVERY_HOST_CONTRACT);
      },
    });
    expect(code).toBe(2);
    expect(collected).toBe(false);
    expect(output.value).not.toContain("different-subnet");
  });

  it("fails before collection when the trusted policy digest is missing or malformed", async () => {
    for (const policyDigest of [undefined, "not-a-sha256", "A".repeat(64)]) {
      let collected = false;
      const output = {
        value: "",
        write(chunk) {
          this.value += chunk;
        },
      };
      const env = {
        ...productionEnv(),
        OVD420_RECOVERY_EGRESS_POLICY_SHA256: policyDigest,
      };
      const code = await runCli({
        env,
        output,
        collectEvidence: async () => {
          collected = true;
          return compliantEvidence(OVD410_RECOVERY_HOST_CONTRACT);
        },
      });
      expect(code).toBe(2);
      expect(collected).toBe(false);
      expect(output.value).toBe(
        "Recovery-host verifier configuration is invalid; failing closed.\n",
      );
    }
  });

  function failingCollector(failWhen, failure) {
    const stable = compliantEvidence(OVD410_RECOVERY_HOST_CONTRACT);
    return (expectations, options) =>
      collectRecoveryHostEvidence(expectations, {
        ...options,
        collectStableEvidence: async () => stable.stable,
        readStartupScript: async () => stable.startupScriptSource,
        readRecoveryEgressControl: async () => stable.recoveryEgressControlSource,
        runCommand: async (_bin, args) => {
          if (failWhen(args)) throw failure();
          return {};
        },
      });
  }

  async function runFailingCli(collectEvidence) {
    const output = { value: "", write(chunk) { this.value += chunk; } };
    const code = await runCli({ env: productionEnv(), output, collectEvidence });
    return { code, lines: output.value.split("\n") };
  }

  it("names the failing lookup and its exit code without echoing command text", async () => {
    const { code, lines } = await runFailingCli(
      failingCollector(
        (args) => args[1] === "firewall-rules" && args[2] === "describe",
        () =>
          Object.assign(new Error("secret-message gcloud failed"), {
            code: 1,
            signal: null,
            killed: false,
            stdout: "secret-stdout",
            stderr: "ERROR: secret-stderr token=abc",
          }),
      ),
    );
    expect(code).toBe(2);
    expect(lines).toEqual([
      "Recovery-host metadata collection failed; failing closed.",
      "Recovery-host collection diagnostic: step=firewall reason=exit exit=1 signal=none timedOut=false",
      "",
    ]);
  });

  it("reports an execFile timeout as timedOut=true on the egress runtime step", async () => {
    const { code, lines } = await runFailingCli(
      failingCollector(
        (args) =>
          args[1] === "ssh" &&
          args.some((arg) =>
            arg.includes(OVD410_RECOVERY_HOST_CONTRACT.recoveryEgressEvidencePath),
          ),
        () =>
          Object.assign(new Error("secret-message timed out"), {
            code: null,
            signal: "SIGTERM",
            killed: true,
            stdout: "",
            stderr: "secret-stderr",
          }),
      ),
    );
    expect(code).toBe(2);
    expect(lines[1]).toBe(
      "Recovery-host collection diagnostic: step=recoveryEgressRuntime reason=timeout exit=none signal=SIGTERM timedOut=true",
    );
  });

  it("reports unparseable command output as reason=invalid-json", async () => {
    const { code, lines } = await runFailingCli(
      failingCollector(
        (args) => args[0] === "iam",
        () => {
          try {
            JSON.parse("secret-stdout: not json");
          } catch (error) {
            return error;
          }
          throw new Error("expected JSON.parse to fail");
        },
      ),
    );
    expect(code).toBe(2);
    expect(lines[1]).toBe(
      "Recovery-host collection diagnostic: step=serviceAccountPolicy reason=invalid-json exit=none signal=none timedOut=false",
    );
  });

  it("never prints stdout, stderr, messages, or command args from a failed step", async () => {
    const failures = [
      failingCollector(
        (args) => args[0] === "compute" && args[1] === "instances",
        () =>
          Object.assign(new Error("secret-message"), {
            code: 7,
            stdout: "secret-stdout",
            stderr: "secret-stderr",
            cmd: "gcloud secret-args",
          }),
      ),
      failingCollector(
        (args) => args[1] === "ssh",
        () =>
          Object.assign(new SyntaxError("Unexpected token secret-stdout"), {
            stderr: "secret-stderr",
          }),
      ),
      async () => {
        throw Object.assign(new Error("secret-message untagged"), {
          stdout: "secret-stdout",
          stderr: "secret-stderr",
        });
      },
    ];
    for (const collectEvidence of failures) {
      const { code, lines } = await runFailingCli(collectEvidence);
      expect(code).toBe(2);
      expect(lines[0]).toBe("Recovery-host metadata collection failed; failing closed.");
      expect(lines[1]).toMatch(
        /^Recovery-host collection diagnostic: step=[A-Za-z]+ reason=[a-z-]+ exit=(\d+|none) signal=(\w+|none) timedOut=(true|false)$/,
      );
      expect(lines).toHaveLength(3);
      expect(lines.join("\n")).not.toContain("secret");
      expect(lines.join("\n")).not.toContain("gcloud");
      expect(lines.join("\n")).not.toContain("--project");
    }
  });
});

describe("recovery-host startup status", () => {
  it("accepts only the exact ready status", () => {
    expect(evaluateRecoveryStartupStatus({ stage: "ready", exitCode: 0 })).toEqual({
      ok: true,
      invalid: false,
      status: { stage: "ready", exitCode: 0 },
    });
    expect(
      evaluateRecoveryStartupStatus({ stage: "display", exitCode: 0 }),
    ).toMatchObject({ ok: false, invalid: false });
    expect(
      evaluateRecoveryStartupStatus({
        stage: "egress-resolution",
        exitCode: 1,
      }),
    ).toMatchObject({ ok: false, invalid: false });
  });

  it("requires stable ready status in the full recovery evidence", () => {
    const failed = compliantEvidence();
    failed.startupStatus = { stage: "image-pull", exitCode: 17 };
    failed.confirmStartupStatus = structuredClone(failed.startupStatus);
    expect(evaluateRecoveryHostEvidence(failed, EXPECTED).failures).toContain(
      "recovery_startup_not_ready",
    );

    const unstable = compliantEvidence();
    unstable.confirmStartupStatus = { stage: "ready", exitCode: 1 };
    const failures = evaluateRecoveryHostEvidence(unstable, EXPECTED).failures;
    expect(failures).toContain("recovery_startup_not_ready");
    expect(failures).toContain("recovery_startup_status_unstable");
  });

  it("uses one fixed status-only SSH command with bounded connection controls", async () => {
    const calls = [];
    const status = await collectRecoveryStartupStatus(EXPECTED, {
      gcloudBin: "synthetic-gcloud",
      runCommand: async (bin, args) => {
        calls.push({ bin, args });
        return { stage: "ready", exitCode: 0 };
      },
    });
    expect(status).toEqual({ stage: "ready", exitCode: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].bin).toBe("synthetic-gcloud");
    expect(calls[0].args).toEqual([
      "compute",
      "ssh",
      EXPECTED.instance,
      "--project",
      EXPECTED.project,
      "--zone",
      EXPECTED.zone,
      "--tunnel-through-iap",
      "--quiet",
      "--ssh-flag=-oBatchMode=yes",
      "--ssh-flag=-oConnectTimeout=10",
      "--ssh-flag=-oConnectionAttempts=1",
      "--ssh-flag=-oServerAliveInterval=5",
      "--ssh-flag=-oServerAliveCountMax=1",
      "--command",
      `sudo cat ${EXPECTED.startupStatusPath}`,
    ]);
  });
});

describe("recovery-host metadata collection", () => {
  it("reads the bounded instance, firewall, repository, and service-account surfaces", async () => {
    const expectedEvidence = compliantEvidence();
    const responses = [
      expectedEvidence.instance,
      expectedEvidence.bootDisk,
      expectedEvidence.firewall,
      expectedEvidence.instanceInventory,
      expectedEvidence.firewallInventory,
      expectedEvidence.serviceAccountPolicy,
      expectedEvidence.artifactRepositoryPolicy,
      expectedEvidence.snapshotBucketPolicy,
      expectedEvidence.projectMetadata,
      expectedEvidence.snapshotBucketMetadata,
      expectedEvidence.iapService,
      expectedEvidence.startupStatus,
      expectedEvidence.recoveryEgressControlAttestation,
      expectedEvidence.recoveryEgressRuntime,
      expectedEvidence.confirmInstance,
      expectedEvidence.confirmBootDisk,
      expectedEvidence.confirmFirewall,
      expectedEvidence.confirmInstanceInventory,
      expectedEvidence.confirmFirewallInventory,
      expectedEvidence.confirmProjectIamPolicy,
      expectedEvidence.confirmServiceAccountPolicy,
      expectedEvidence.confirmArtifactRepositoryPolicy,
      expectedEvidence.confirmSnapshotBucketPolicy,
      expectedEvidence.confirmProjectMetadata,
      expectedEvidence.confirmSnapshotBucketMetadata,
      expectedEvidence.confirmIapService,
      expectedEvidence.confirmStartupStatus,
      expectedEvidence.confirmRecoveryEgressRuntime,
      expectedEvidence.confirmRecoveryEgressControlAttestation,
    ];
    const calls = [];
    const evidence = await collectRecoveryHostEvidence(EXPECTED, {
      gcloudBin: "synthetic-gcloud",
      collectStableEvidence: async (expectations, options) => {
        expect(expectations).toBe(EXPECTED);
        expect(options.gcloudBin).toBe("synthetic-gcloud");
        return expectedEvidence.stable;
      },
      runCommand: async (bin, args) => {
        calls.push({ bin, args });
        return responses[calls.length - 1];
      },
      readStartupScript: async (filePath) => {
        expect(filePath.endsWith(EXPECTED.startupScript)).toBe(true);
        return expectedEvidence.startupScriptSource;
      },
      readRecoveryEgressControl: async (filePath) => {
        expect(filePath.endsWith(EXPECTED.recoveryEgressControlScript)).toBe(
          true,
        );
        return expectedEvidence.recoveryEgressControlSource;
      },
    });

    expect(evidence).toEqual(expectedEvidence);
    expect(calls).toHaveLength(29);
    expect(calls.filter((call) => call.args[1] === "disks")).toHaveLength(2);
    expect(calls.every((call) => call.bin === "synthetic-gcloud")).toBe(true);
    expect(calls.filter((call) => call.args[1] === "instances")).toHaveLength(4);
    expect(
      calls.some((call) =>
        call.args.includes("--format=json(name,zone,status,networkInterfaces)"),
      ),
    ).toBe(true);
    expect(calls.filter((call) => call.args[1] === "firewall-rules")).toHaveLength(4);
    expect(calls.some((call) => call.args[0] === "iam")).toBe(true);
    expect(calls.some((call) => call.args[0] === "artifacts")).toBe(true);
    expect(calls.some((call) => call.args[0] === "services")).toBe(true);
    expect(calls.some((call) => call.args[0] === "storage")).toBe(true);
    expect(
      calls.filter(
        (call) => call.args[0] === "compute" && call.args[1] === "ssh",
      ),
    ).toHaveLength(6);
    const runtimeCalls = calls.filter(
      (call) =>
        call.args[0] === "compute" &&
        call.args[1] === "ssh" &&
        call.args.some((arg) =>
          arg.includes(EXPECTED.recoveryEgressEvidencePath),
        ),
    );
    const attestationCalls = calls.filter(
      (call) =>
        call.args[0] === "compute" &&
        call.args[1] === "ssh" &&
        call.args.some((arg) => arg.includes("sha256sum")),
    );
    const startupStatusCalls = calls.filter(
      (call) =>
        call.args[0] === "compute" &&
        call.args[1] === "ssh" &&
        call.args.includes(`sudo cat ${EXPECTED.startupStatusPath}`),
    );
    expect(runtimeCalls).toHaveLength(2);
    expect(attestationCalls).toHaveLength(2);
    expect(startupStatusCalls).toHaveLength(2);
    const boundedSshPrefix = [
      "compute",
      "ssh",
      EXPECTED.instance,
      "--project",
      EXPECTED.project,
      "--zone",
      EXPECTED.zone,
      "--tunnel-through-iap",
      "--quiet",
      "--ssh-flag=-oBatchMode=yes",
      "--ssh-flag=-oConnectTimeout=10",
      "--ssh-flag=-oConnectionAttempts=1",
      "--ssh-flag=-oServerAliveInterval=5",
      "--ssh-flag=-oServerAliveCountMax=1",
      "--command",
    ];
    for (const call of [...runtimeCalls, ...attestationCalls, ...startupStatusCalls]) {
      expect(call.args.slice(0, boundedSshPrefix.length)).toEqual(boundedSshPrefix);
      expect(call.args).toHaveLength(boundedSshPrefix.length + 1);
    }
    expect(
      runtimeCalls.every((call) =>
        call.args.includes(
          `sudo ${EXPECTED.recoveryEgressControlPath} verify ${EXPECTED.recoveryEgressPolicySha256} >/dev/null && sudo cat ${EXPECTED.recoveryEgressEvidencePath}`,
        ),
      ),
    ).toBe(true);
    expect(
      attestationCalls.every(
        (call) =>
          call.args.some((arg) => arg.includes('test ! -L "$control"')) &&
          call.args.some((arg) =>
            arg.includes(
              'digest="$(sha256sum "$control" | cut -d " " -f 1)"',
            ),
          ) &&
          call.args.some((arg) => arg.includes("stat -c %u")) &&
          call.args.some((arg) => arg.includes("stat -c %g")) &&
          call.args.some((arg) => arg.includes("stat -c %a")),
      ),
    ).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("address=");
  });
});

describe("recovery-host startup contract", () => {
  it("pulls only the pinned image and exposes the display on loopback", async () => {
    const source = await readFile(OVD410_RECOVERY_HOST_CONTRACT.startupScript, "utf8");
    expect(
      spawnSync("bash", ["-n", OVD410_RECOVERY_HOST_CONTRACT.startupScript], {
        encoding: "utf8",
      }).status,
    ).toBe(0);
    expect(source).toContain("set -Eeuo pipefail");
    expect(source).toContain(
      `readonly STARTUP_STATUS="${OVD410_RECOVERY_HOST_CONTRACT.startupStatusPath}"`,
    );
    expect(source).toContain(
      "printf '{\"stage\":\"%s\",\"exitCode\":%s}\\n'",
    );
    expect(source).toContain('status_tmp="$(mktemp "${STARTUP_STATUS}.tmp.XXXXXX")"');
    expect(source).toContain('chown root:root "$status_tmp"');
    expect(source).toContain('chmod 0600 "$status_tmp"');
    expect(source).toContain('mv -fT -- "$status_tmp" "$STARTUP_STATUS"');
    expect(source.indexOf("trap 'record_startup_failure")).toBeLessThan(
      source.indexOf("apt-get update"),
    );
    const installFailureStages = [
      "egress-dependencies",
      "egress-policy",
      "egress-resolution",
      "egress-network",
      "egress-network-create",
      "egress-network-contract",
      "egress-network-ipv6",
      "egress-network-ipv6-verify",
      "egress-configuration",
      "egress-firewall",
      "egress-services",
      "egress-verification",
      "egress-verification-policy",
      "egress-verification-network",
      "egress-verification-ipv6",
      "egress-verification-empty-network",
      "egress-verification-address-map",
      "egress-verification-config",
      "egress-verification-units",
      "egress-verification-dns-config",
      "egress-verification-gateway-config",
      "egress-verification-dns-tcp",
      "egress-verification-dns-udp",
      "egress-verification-gateway-listener",
      "egress-verification-firewall",
      "egress-verification-gateway-dns",
      "egress-verification-evidence",
    ];
    let priorStageIndex = -1;
    for (const stage of OVD410_RECOVERY_HOST_CONTRACT.startupStages.filter(
      (candidate) => !installFailureStages.includes(candidate),
    )) {
      const stageIndex = source.indexOf(`set_startup_stage ${stage}`);
      expect(stageIndex).toBeGreaterThan(priorStageIndex);
      priorStageIndex = stageIndex;
    }
    for (const stage of installFailureStages) {
      expect(source).toContain(stage);
    }
    expect(source).toContain("*)\n        ;;");
    expect(source.indexOf('install -m 0600 /dev/null "$READY_MARKER"')).toBeLessThan(
      source.indexOf("set_startup_stage ready"),
    );
    for (const forbidden of [
      "BASH_COMMAND",
      "LINENO",
      "journalctl",
      "get-serial-port-output",
      "startup-script-log",
    ]) {
      expect(source).not.toContain(forbidden);
    }
    expect(source).toContain(
      "^us-west1-docker\\.pkg\\.dev/overdrafter-worker-9133/cloud-run-source-deploy/",
    );
    const patternSource = source.match(/readonly OVD410_IMAGE_PATTERN='([^']+)'/)?.[1];
    expect(patternSource).toBeDefined();
    const imagePattern = new RegExp(patternSource);
    expect(
      imagePattern.test(
        `us-west1-docker.pkg.dev/overdrafter-worker-9133/cloud-run-source-deploy/worker@sha256:${"a".repeat(64)}`,
      ),
    ).toBe(true);
    expect(
      imagePattern.test(`evil.example/worker@sha256:${"a".repeat(64)}`),
    ).toBe(false);
    expect(source.indexOf("OVD410_IMAGE_PATTERN")).toBeLessThan(
      source.indexOf("OVD410_ACCESS_TOKEN"),
    );
    expect(source).toContain('docker pull --quiet "$OVD410_WORKER_IMAGE"');
    expect(source).toContain("x11vnc -display :99 -localhost");
    expect(source).toContain(
      "websockify --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900",
    );
    expect(source).not.toContain(
      "iptables -C DOCKER-USER -p udp -d 169.254.169.254/32 --dport 53 -j ACCEPT",
    );
    expect(source).not.toContain(
      "iptables -C DOCKER-USER -p tcp -d 169.254.169.254/32 --dport 53 -j ACCEPT",
    );
    expect(source).toContain(
      "iptables -C DOCKER-USER -d 169.254.169.254/32 -j REJECT",
    );
    expect(source).toContain(
      '"$OVD420_CONTROL_PATH" install "$OVD420_POLICY_TMP"',
    );
    expect(source).toContain('"$OVD420_CONTROL_PATH" verify');
    expect(source).not.toContain("dist/tools/xometryAuth.js");
    expect(source).not.toContain("dist/tools/probeXometryProfileAuth.js");
    expect(source).not.toContain("XOMETRY_PROFILE_SNAPSHOT_BUCKET");
  });

  it("atomically records the original failing stage and exit code", async () => {
    const source = await readFile(
      OVD410_RECOVERY_HOST_CONTRACT.startupScript,
      "utf8",
    );
    const statusDirectory = await mkdtemp(join(tmpdir(), "ovd410-startup-"));
    const statusPath = join(statusDirectory, "status.json");
    try {
      await writeFile(statusPath, "stale\n", { mode: 0o600 });
      const instrumentation = source
        .slice(
          source.indexOf("readonly STARTUP_STATUS="),
          source.indexOf("export DEBIAN_FRONTEND="),
        )
        .replace(OVD410_RECOVERY_HOST_CONTRACT.startupStatusPath, statusPath)
        .replace("(( EUID == 0 )) || return 77", ":")
        .replace('chown root:root "$status_tmp"', ":")
        .replace(
          'mv -fT -- "$status_tmp" "$STARTUP_STATUS"',
          'mv -f -- "$status_tmp" "$STARTUP_STATUS"',
        )
        .replace(
          'write_startup_status "$OVD410_STARTUP_STAGE" "$exit_code" || true',
          'write_startup_status "$OVD410_STARTUP_STAGE" "$exit_code"',
        );
      const result = spawnSync(
        "bash",
        [
          "-c",
          `set -Eeuo pipefail
umask 077
${instrumentation}
set_startup_stage image-pull
fail_stage() { return 23; }
fail_stage`,
        ],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(23);
      expect(
        await readFile(statusPath, "utf8"),
        `${result.stderr}\n${result.stdout}`,
      ).toBe(
        '{"stage":"image-pull","exitCode":23}\n',
      );
      expect((await stat(statusPath)).mode & 0o777).toBe(0o600);
      expect(await readdir(statusDirectory)).toEqual(["status.json"]);
    } finally {
      await rm(statusDirectory, { recursive: true, force: true });
    }
  });

  describe("root-owned allowlisted egress install phase sanitized status", () => {
    let statusDirectory;
    let statusPath;
    let phasePath;
    let instrumentation;

    beforeEach(async () => {
      const source = await readFile(
        OVD410_RECOVERY_HOST_CONTRACT.startupScript,
        "utf8",
      );
      statusDirectory = await mkdtemp(join(tmpdir(), "ovd410-egress-status-"));
      statusPath = join(statusDirectory, "status.json");
      phasePath = join(statusDirectory, "phase");
      instrumentation = source
        .slice(
          source.indexOf("readonly STARTUP_STATUS="),
          source.indexOf("export DEBIAN_FRONTEND="),
        )
        .replace(OVD410_RECOVERY_HOST_CONTRACT.startupStatusPath, statusPath)
        .replace("/run/ovd420-recovery-egress-install-phase", phasePath)
        .replace("(( EUID == 0 )) || return 77", ":")
        .replace('chown root:root "$status_tmp"', ":")
        .replace(
          'mv -fT -- "$status_tmp" "$STARTUP_STATUS"',
          'mv -f -- "$status_tmp" "$STARTUP_STATUS"',
        )
        .replace(
          'write_startup_status "$OVD410_STARTUP_STAGE" "$exit_code" || true',
          'write_startup_status "$OVD410_STARTUP_STAGE" "$exit_code"',
        );
    });

    afterEach(async () => {
      await rm(statusDirectory, { recursive: true, force: true });
    });

    const runFailure = async ({
        phase,
        statOutput = "0:0:600",
        symlinkMarker = false,
        exitCode,
      }) => {
        await rm(phasePath, { force: true });
        const phaseTarget = join(statusDirectory, "phase-target");
        await rm(phaseTarget, { force: true });
        if (symlinkMarker) {
          await writeFile(phaseTarget, phase, { mode: 0o600 });
          await symlink(phaseTarget, phasePath);
        } else {
          await writeFile(phasePath, phase, { mode: 0o600 });
        }
        return spawnSync(
          "bash",
          [
            "-c",
            `set -Eeuo pipefail
umask 077
stat() { printf '%s\\n' "$TEST_STAT_OUTPUT"; }
${instrumentation}
set_startup_stage egress-install
fail_install() { return "$TEST_EXIT_CODE"; }
fail_install`,
          ],
          {
            encoding: "utf8",
            env: {
              ...process.env,
              TEST_EXIT_CODE: String(exitCode),
              TEST_STAT_OUTPUT: statOutput,
            },
          },
        );
      };

    it.each([
      ["resolution", "egress-resolution"],
      ["network-create", "egress-network-create"],
      ["network-contract", "egress-network-contract"],
      ["network-ipv6", "egress-network-ipv6"],
      ["network-ipv6-verify", "egress-network-ipv6-verify"],
      ["verification-policy", "egress-verification-policy"],
      ["verification-network", "egress-verification-network"],
      ["verification-ipv6", "egress-verification-ipv6"],
      ["verification-empty-network", "egress-verification-empty-network"],
      ["verification-address-map", "egress-verification-address-map"],
      ["verification-config", "egress-verification-config"],
      ["verification-units", "egress-verification-units"],
      ["verification-dns-config", "egress-verification-dns-config"],
      ["verification-gateway-config", "egress-verification-gateway-config"],
      ["verification-dns-tcp", "egress-verification-dns-tcp"],
      ["verification-dns-udp", "egress-verification-dns-udp"],
      ["verification-gateway-listener", "egress-verification-gateway-listener"],
      ["verification-firewall", "egress-verification-firewall"],
      ["verification-gateway-dns", "egress-verification-gateway-dns"],
      ["verification-evidence", "egress-verification-evidence"],
    ])("maps allowlisted phase %s to stage %s", async (phase, stage) => {
      const result = await runFailure({
        phase: `${phase}\n`,
        exitCode: 19,
      });
      expect(result.status, result.stderr).toBe(19);
      expect(await readFile(statusPath, "utf8")).toBe(
        `{"stage":"${stage}","exitCode":19}\n`,
      );
    });

    it.each([
      { name: "untrusted phase detail", phase: "untrusted-detail\n", exitCode: 20 },
      { name: "extra untrusted line", phase: "resolution\nuntrusted-detail\n", exitCode: 21 },
      { name: "non-root owner", phase: "resolution\n", statOutput: "1:0:600", exitCode: 22 },
      { name: "mode 640", phase: "resolution\n", statOutput: "0:0:640", exitCode: 23 },
      { name: "symlink marker", phase: "resolution\n", symlinkMarker: true, exitCode: 24 },
    ])("falls back to egress-install for $name", async (scenario) => {
      const invalidResult = await runFailure(scenario);
      expect(invalidResult.status, invalidResult.stderr).toBe(
        scenario.exitCode,
      );
      expect(await readFile(statusPath, "utf8")).toBe(
        `{"stage":"egress-install","exitCode":${scenario.exitCode}}\n`,
      );
    });
  });
});

describe("recovery-host runbook contract", () => {
  it("keeps every recovery block fail-fast and preserves explicit isolation gates", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const section = source.slice(
      source.indexOf("## Exact-runtime recovery through the fixed path"),
      source.indexOf("## Cost envelope"),
    );
    const bashBlocks = [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map(
      (match) => match[1],
    );
    const fullRecoveryBlock = bashBlocks.find(
      (block) =>
        block.includes("ovd420-recovery-egress-control launch") &&
        block.includes("full-recovery"),
    );
    const startupProbeBlock = bashBlocks.find((block) =>
      block.includes("--startup-status"),
    );
    const provisioningBlock = bashBlocks.find(
      (block) =>
        block.includes("gcloud services enable iap.googleapis.com") &&
        block.includes("gcloud compute instances create"),
    );
    const tunnelOnlyBlock = bashBlocks.find(
      (block) =>
        block.includes("--ssh-flag='-N'") &&
        block.includes("--ssh-flag='-L127.0.0.1:6080:127.0.0.1:6080'"),
    );
    const interactiveRecoveryBlock = bashBlocks.find(
      (block) =>
        block.includes("gcloud compute ssh overdrafter-xometry-auth-recovery") &&
        block.includes("# Run from the original trapped operator shell"),
    );
    const localTransferBlock = bashBlocks.find(
      (block) =>
        block.includes("operator-known absolute local archive directory") &&
        block.includes("gcloud compute scp"),
    );
    const explicitTeardownBlock = bashBlocks.find(
      (block) =>
        block.includes("OVD410_EXPLICIT_TEARDOWN_STATUS=$?") &&
        block.includes("OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF"),
    );
    const seedBlock = bashBlocks.find(
      (block) =>
        block.includes("--if-generation-match=0") &&
        block.includes("gcloud storage buckets add-iam-policy-binding"),
    );
    const localCleanupBlock = bashBlocks.find(
      (block) =>
        block.includes("cleanup_ovd410_local_archive") &&
        block.includes("trap - EXIT HUP INT TERM"),
    );

    expect(bashBlocks.length).toBeGreaterThan(0);
    expect(bashBlocks.every((block) => block.startsWith("set -euo pipefail\n"))).toBe(
      true,
    );
    expect(section).toContain("gcloud storage objects list");
    expect(section).not.toContain("gcloud storage ls --all-versions");
    expect(section).toContain("Keep the reviewed production policy\nuncommitted");
    expect(section).toContain("OVD420_RECOVERY_EGRESS_POLICY_SHA256");
    expect(section).toContain(
      'OVD420_RECOVERY_EGRESS_POLICY_SHA256="$OVD420_RECOVERY_EGRESS_POLICY_SHA256"',
    );
    expect(section).toContain("ovd420-recovery-egress-control launch");
    expect(section).toContain("--network none");
    // The worker image defaults to pwuser; the export reads and writes the
    // root-owned 0700 credential directory, so it keeps uid 0 explicitly.
    expect(section).toContain("sudo docker run --rm \\\n  --user 0:0 \\\n  --network none \\");
    expect(section).not.toContain("--network bridge");
    expect(fullRecoveryBlock).toBeDefined();
    expect(startupProbeBlock).toBeDefined();
    expect(provisioningBlock).toBeDefined();
    expect(tunnelOnlyBlock).toBeDefined();
    expect(interactiveRecoveryBlock).toBeDefined();
    expect(localTransferBlock).toBeDefined();
    expect(explicitTeardownBlock).toBeDefined();
    expect(seedBlock).toBeDefined();
    expect(localCleanupBlock).toBeDefined();
    const executableStartupProbeBlock = startupProbeBlock.replace(
      "set -euo pipefail\n",
      `set -euo pipefail
cleanup_ovd410_recovery_ceremony() {
  local preserved_code="\${1:-0}"
  trap - EXIT
  exit "$preserved_code"
}
`,
    );
    expect(
      bashBlocks.every(
        (block) => spawnSync("bash", ["-n"], { input: block }).status === 0,
      ),
    ).toBe(true);
    expect(
      spawnSync("bash", ["-n"], {
        encoding: "utf8",
        input: startupProbeBlock,
      }).status,
    ).toBe(0);
    expect(startupProbeBlock).toContain(
      "readonly OVD410_STARTUP_OBSERVATION_SECONDS=1200",
    );
    expect(startupProbeBlock).toContain(
      "OVD410_STARTUP_DEADLINE=$((SECONDS + OVD410_STARTUP_OBSERVATION_SECONDS))",
    );
    expect(startupProbeBlock).toContain("while :; do");
    expect(startupProbeBlock).toContain(
      "if (( SECONDS >= OVD410_STARTUP_DEADLINE )); then",
    );
    expect(startupProbeBlock).toContain(
      'sleep "$OVD410_STARTUP_SLEEP_SECONDS"',
    );
    expect(startupProbeBlock).toContain(
      "stage=(bootstrap|packages|docker|display|metadata|registry-auth|image-pull|egress-install|egress-dependencies|egress-policy|egress-resolution|egress-network|egress-network-create|egress-network-contract|egress-network-ipv6|egress-network-ipv6-verify|egress-configuration|egress-firewall|egress-services|egress-verification|egress-verification-policy|egress-verification-network|egress-verification-ipv6|egress-verification-empty-network|egress-verification-address-map|egress-verification-config|egress-verification-units|egress-verification-dns-config|egress-verification-gateway-config|egress-verification-dns-tcp|egress-verification-dns-udp|egress-verification-gateway-listener|egress-verification-firewall|egress-verification-gateway-dns|egress-verification-evidence|egress-verify|display-verify|ready)",
    );
    expect(startupProbeBlock).not.toContain("stage=[a-z-]+");
    expect(startupProbeBlock).not.toContain("stage=*)");
    expect(startupProbeBlock).not.toContain("for _attempt in $(seq 1 12)");
    expect(startupProbeBlock).toContain("2>/dev/null");
    expect(startupProbeBlock).toContain("stage=ready exit=0");
    expect(startupProbeBlock).toContain("trap - EXIT");
    expect(startupProbeBlock).toContain("trap '' HUP INT TERM");
    expect(startupProbeBlock).toContain("OVD410_STARTUP_RESULT_FILE");
    expect(startupProbeBlock).toContain("persist_ovd410_startup_status");
    expect(
      startupProbeBlock.indexOf("trap 'cleanup_ovd410_startup_probe"),
    ).toBeLessThan(
      startupProbeBlock.indexOf("validate_ovd410_startup_result_path()"),
    );
    expect(startupProbeBlock.indexOf("trap '' HUP INT TERM")).toBeLessThan(
      startupProbeBlock.indexOf("node scripts/teardown-ovd410-recovery-host.mjs"),
    );
    const cleanupProbeBlock = startupProbeBlock.slice(
      startupProbeBlock.lastIndexOf("cleanup_ovd410_startup_probe()"),
      startupProbeBlock.indexOf(
        ': "${OVD410_STARTUP_RESULT_FILE:?set an unused absolute local result path}"',
      ),
    );
    expect(
      cleanupProbeBlock.indexOf("persist_ovd410_startup_status"),
    ).toBeLessThan(
      cleanupProbeBlock.indexOf("node scripts/teardown-ovd410-recovery-host.mjs"),
    );
    expect(cleanupProbeBlock).not.toContain("--startup-status");
    expect(
      startupProbeBlock.indexOf(
        'persist_ovd410_startup_status "$OVD410_STARTUP_STATUS" || exit 2',
      ),
    ).toBeLessThan(
      startupProbeBlock.indexOf("OVD410_STARTUP_TEARDOWN_REQUIRED='FALSE'"),
    );
    expect(startupProbeBlock).not.toContain("journalctl");
    expect(startupProbeBlock).not.toContain("get-serial-port-output");
    expect(section.indexOf("--startup-status")).toBeLessThan(
      section.indexOf("npm run verify:xometry-recovery-host"),
    );
    const probeDirectory = await mkdtemp(join(tmpdir(), "ovd410-probe-"));
    const probeBin = join(probeDirectory, "bin");
    const teardownMarker = join(probeDirectory, "teardown-called");
    const startupResult = join(probeDirectory, "startup-result");
    try {
      await mkdir(probeBin, { recursive: true });
      const nodeStub = join(probeBin, "node");
      const sleepStub = join(probeBin, "sleep");
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=image-pull exit=17'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  cat "$OVD410_STARTUP_RESULT_FILE" >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      await writeFile(sleepStub, "#!/usr/bin/env bash\nexit 0\n");
      await chmod(nodeStub, 0o700);
      await chmod(sleepStub, 0o700);
      const probeResult = spawnSync("bash", ["-c", executableStartupProbeBlock], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${probeBin}:${process.env.PATH}`,
          TEARDOWN_MARKER: teardownMarker,
          OVD410_STARTUP_RESULT_FILE: startupResult,
        },
      });
      expect(probeResult.status).toBe(1);
      expect(probeResult.stdout).toContain("stage=image-pull exit=17");
      expect(await readFile(startupResult, "utf8")).toBe(
        "stage=image-pull exit=17\n",
      );
      expect((await stat(startupResult)).mode & 0o777).toBe(0o600);
      expect(await readFile(teardownMarker, "utf8")).toBe(
        "stage=image-pull exit=17\n",
      );

      await rm(teardownMarker, { force: true });
      const publicationFailureResult = join(
        probeDirectory,
        "publication-failure-result",
      );
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=image-pull exit=17'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  : >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      const lnStub = join(probeBin, "ln");
      await writeFile(lnStub, "#!/usr/bin/env bash\nexit 1\n");
      await chmod(nodeStub, 0o700);
      await chmod(lnStub, 0o700);
      const publicationFailure = spawnSync(
        "bash",
        ["-c", executableStartupProbeBlock],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${probeBin}:${process.env.PATH}`,
            TEARDOWN_MARKER: teardownMarker,
            OVD410_STARTUP_RESULT_FILE: publicationFailureResult,
          },
        },
      );
      expect(publicationFailure.status).toBe(2);
      expect(await readFile(teardownMarker, "utf8")).toBe("");
      await expect(stat(publicationFailureResult)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(
        (await readdir(probeDirectory)).some((entry) =>
          entry.startsWith("publication-failure-result.tmp."),
        ),
      ).toBe(false);

      await rm(teardownMarker, { force: true });
      await rm(lnStub, { force: true });
      const gnuStatResult = join(probeDirectory, "gnu-stat-result");
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=image-pull exit=17'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  cat "$OVD410_STARTUP_RESULT_FILE" >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      const statStub = join(probeBin, "stat");
      await writeFile(
        statStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == '-f' ]]; then
  printf '%s\\n' 'gnu-filesystem-output'
  exit 0
fi
if [[ "$1" == '-c' && "$2" == '%a' ]]; then
  target=''
  for argument in "$@"; do
    target="$argument"
  done
  if [[ -d "$target" ]]; then
    printf '%s\\n' '700'
  else
    printf '%s\\n' '600'
  fi
  exit 0
fi
exit 99
`,
      );
      await chmod(nodeStub, 0o700);
      await chmod(statStub, 0o700);
      const gnuStatFallback = spawnSync(
        "bash",
        ["-c", executableStartupProbeBlock],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${probeBin}:${process.env.PATH}`,
            TEARDOWN_MARKER: teardownMarker,
            OVD410_STARTUP_RESULT_FILE: gnuStatResult,
          },
        },
      );
      expect(gnuStatFallback.status).toBe(1);
      expect(await readFile(gnuStatResult, "utf8")).toBe(
        "stage=image-pull exit=17\n",
      );
      expect(await readFile(teardownMarker, "utf8")).toBe(
        "stage=image-pull exit=17\n",
      );
    } finally {
      await rm(probeDirectory, { recursive: true, force: true });
    }

    const deadlineProbeDirectory = await mkdtemp(
      join(tmpdir(), "ovd410-deadline-probe-"),
    );
    const deadlineProbeBin = join(deadlineProbeDirectory, "bin");
    const deadlineTeardownMarker = join(
      deadlineProbeDirectory,
      "teardown-called",
    );
    const deadlineStatusCounter = join(
      deadlineProbeDirectory,
      "status-called",
    );
    const readyStartupResult = join(deadlineProbeDirectory, "ready-result");
    const unknownStartupResult = join(deadlineProbeDirectory, "unknown-result");
    const malformedStartupResult = join(
      deadlineProbeDirectory,
      "malformed-result",
    );
    const hupStartupResult = join(deadlineProbeDirectory, "hup-result");
    const preexistingStartupResult = join(
      deadlineProbeDirectory,
      "preexisting-result",
    );
    try {
      await mkdir(deadlineProbeBin, { recursive: true });
      const nodeStub = join(deadlineProbeBin, "node");
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  if [[ ! -e "$STATUS_COUNTER" ]]; then
    : >"$STATUS_COUNTER"
    printf '%s\\n' 'stage=image-pull exit=0'
    exit 1
  fi
  printf '%s\\n' 'stage=ready exit=0'
  exit 0
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  : >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      await chmod(nodeStub, 0o700);
      const boundedDeadlineBlock = executableStartupProbeBlock
        .replace(
          "readonly OVD410_STARTUP_OBSERVATION_SECONDS=1200",
          "readonly OVD410_STARTUP_OBSERVATION_SECONDS=2",
        )
        .replace(
          'sleep "$OVD410_STARTUP_SLEEP_SECONDS"',
          "SECONDS=$((SECONDS + OVD410_STARTUP_SLEEP_SECONDS))",
        );
      const deadlineResult = spawnSync("bash", ["-c", boundedDeadlineBlock], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${deadlineProbeBin}:${process.env.PATH}`,
          STATUS_COUNTER: deadlineStatusCounter,
          TEARDOWN_MARKER: deadlineTeardownMarker,
          OVD410_STARTUP_RESULT_FILE: readyStartupResult,
        },
      });
      expect(deadlineResult.status).toBe(0);
      expect(deadlineResult.stdout).toBe("stage=ready exit=0\n");
      expect(await readFile(readyStartupResult, "utf8")).toBe(
        "stage=ready exit=0\n",
      );
      expect((await stat(readyStartupResult)).mode & 0o777).toBe(0o600);
      await expect(stat(deadlineTeardownMarker)).rejects.toMatchObject({
        code: "ENOENT",
      });

      await rm(deadlineStatusCounter, { force: true });
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=unknown-stage exit=1'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  : >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      await chmod(nodeStub, 0o700);
      const unknownStageResult = spawnSync("bash", ["-c", boundedDeadlineBlock], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${deadlineProbeBin}:${process.env.PATH}`,
          TEARDOWN_MARKER: deadlineTeardownMarker,
          OVD410_STARTUP_RESULT_FILE: unknownStartupResult,
        },
      });
      expect(unknownStageResult.status).toBe(1);
      expect(unknownStageResult.stdout).toBe("startup-status-unavailable\n");
      expect(unknownStageResult.stdout).not.toContain("unknown-stage");
      expect(await readFile(unknownStartupResult, "utf8")).toBe(
        "startup-status-unavailable\n",
      );
      expect(await readFile(deadlineTeardownMarker, "utf8")).toBe("");

      await rm(deadlineTeardownMarker, { force: true });
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=image-pull exit=0' 'untrusted-extra-output'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  : >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      await chmod(nodeStub, 0o700);
      const malformedResult = spawnSync("bash", ["-c", boundedDeadlineBlock], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${deadlineProbeBin}:${process.env.PATH}`,
          TEARDOWN_MARKER: deadlineTeardownMarker,
          OVD410_STARTUP_RESULT_FILE: malformedStartupResult,
        },
      });
      expect(malformedResult.status).toBe(1);
      expect(malformedResult.stdout).toBe("startup-status-unavailable\n");
      expect(malformedResult.stdout).not.toContain("untrusted-extra-output");
      expect(await readFile(malformedStartupResult, "utf8")).toBe(
        "startup-status-unavailable\n",
      );
      expect(await readFile(deadlineTeardownMarker, "utf8")).toBe("");

      await rm(deadlineTeardownMarker, { force: true });
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  printf '%s\\n' 'stage=image-pull exit=0'
  exit 1
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  cat "$OVD410_STARTUP_RESULT_FILE" >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      const sleepStub = join(deadlineProbeBin, "sleep");
      await writeFile(
        sleepStub,
        "#!/usr/bin/env bash\nkill -HUP \"$PPID\"\nexit 0\n",
      );
      await chmod(nodeStub, 0o700);
      await chmod(sleepStub, 0o700);
      const hupResult = spawnSync("bash", ["-c", executableStartupProbeBlock], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${deadlineProbeBin}:${process.env.PATH}`,
          TEARDOWN_MARKER: deadlineTeardownMarker,
          OVD410_STARTUP_RESULT_FILE: hupStartupResult,
        },
      });
      expect(hupResult.status).toBe(130);
      expect(await readFile(hupStartupResult, "utf8")).toBe(
        "stage=image-pull exit=0\n",
      );
      expect(await readFile(deadlineTeardownMarker, "utf8")).toBe(
        "stage=image-pull exit=0\n",
      );

      await rm(deadlineTeardownMarker, { force: true });
      await rm(deadlineStatusCounter, { force: true });
      await writeFile(preexistingStartupResult, "operator-owned-evidence\n");
      await writeFile(
        nodeStub,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"--startup-status"* ]]; then
  : >"$STATUS_COUNTER"
  exit 99
fi
if [[ "$*" == *"teardown-ovd410-recovery-host.mjs"* ]]; then
  : >"$TEARDOWN_MARKER"
  exit 0
fi
exit 99
`,
      );
      await chmod(nodeStub, 0o700);
      const preexistingResult = spawnSync(
        "bash",
        ["-c", boundedDeadlineBlock],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${deadlineProbeBin}:${process.env.PATH}`,
            STATUS_COUNTER: deadlineStatusCounter,
            TEARDOWN_MARKER: deadlineTeardownMarker,
            OVD410_STARTUP_RESULT_FILE: preexistingStartupResult,
          },
        },
      );
      expect(preexistingResult.status).toBe(2);
      expect(await readFile(preexistingStartupResult, "utf8")).toBe(
        "operator-owned-evidence\n",
      );
      await expect(stat(deadlineStatusCounter)).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(await readFile(deadlineTeardownMarker, "utf8")).toBe("");

      await rm(deadlineTeardownMarker, { force: true });
      const invalidParentResult = spawnSync(
        "bash",
        ["-c", boundedDeadlineBlock],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${deadlineProbeBin}:${process.env.PATH}`,
            STATUS_COUNTER: deadlineStatusCounter,
            TEARDOWN_MARKER: deadlineTeardownMarker,
            OVD410_STARTUP_RESULT_FILE: join(
              deadlineProbeDirectory,
              "missing-parent",
              "result",
            ),
          },
        },
      );
      expect(invalidParentResult.status).toBe(2);
      expect(await readFile(deadlineTeardownMarker, "utf8")).toBe("");
    } finally {
      await rm(deadlineProbeDirectory, { recursive: true, force: true });
    }
    expect(fullRecoveryBlock).not.toContain("--network");
    expect(fullRecoveryBlock).toContain("full-recovery");
    expect(fullRecoveryBlock).toContain("OVD410_APPROVED_WORKER_IMAGE");
    expect(fullRecoveryBlock).toContain("OVD410_HOST_WORKER_IMAGE");
    expect(fullRecoveryBlock).toContain(
      'test "$OVD410_HOST_WORKER_IMAGE" = "$OVD410_APPROVED_WORKER_IMAGE"',
    );
    expect(fullRecoveryBlock).toContain(
      '"$OVD410_APPROVED_WORKER_IMAGE"',
    );
    expect(fullRecoveryBlock.indexOf("OVD410_APPROVED_WORKER_IMAGE")).toBeLessThan(
      fullRecoveryBlock.indexOf("ovd420-recovery-egress-control launch"),
    );
    expect(provisioningBlock.indexOf("cleanup_ovd410_recovery_ceremony()"))
      .toBeLessThan(provisioningBlock.indexOf("gcloud services enable iap.googleapis.com"));
    expect(provisioningBlock.indexOf("trap 'cleanup_ovd410_recovery_ceremony"))
      .toBeLessThan(provisioningBlock.indexOf("gcloud services enable iap.googleapis.com"));
    expect(explicitTeardownBlock.indexOf("node scripts/teardown-ovd410-recovery-host.mjs"))
      .toBeLessThan(explicitTeardownBlock.indexOf("OVD410_EXPLICIT_TEARDOWN_STATUS=$?"));
    expect(explicitTeardownBlock.indexOf("OVD410_EXPLICIT_TEARDOWN_STATUS=$?"))
      .toBeLessThan(explicitTeardownBlock.indexOf('if [[ "$OVD410_EXPLICIT_TEARDOWN_STATUS" -ne 0 ]]'));
    expect(explicitTeardownBlock.indexOf('if [[ "$OVD410_EXPLICIT_TEARDOWN_STATUS" -ne 0 ]]'))
      .toBeLessThan(explicitTeardownBlock.indexOf("OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF='TRUE'"));
    expect(explicitTeardownBlock.indexOf('test "$OVD410_EXPLICIT_TEARDOWN_STATUS" -eq 0'))
      .toBeLessThan(explicitTeardownBlock.indexOf("OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'"));
    expect(explicitTeardownBlock.indexOf('test "$OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF" = \'TRUE\''))
      .toBeLessThan(explicitTeardownBlock.indexOf("OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'"));
    expect(section.match(/OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'/g)).toHaveLength(1);
    expect(tunnelOnlyBlock).toContain("--ssh-flag='-N'");
    expect(interactiveRecoveryBlock).not.toContain("--ssh-flag='-N'");
    expect(interactiveRecoveryBlock).not.toContain("--ssh-flag='-L");
    expect(interactiveRecoveryBlock).not.toContain("&");
    expect(section).toContain("original dedicated operator shell");
    expect(section).toContain("Do not open a\nthird untrapped terminal");
    expect(localTransferBlock.indexOf("validate_ovd410_local_archive_target"))
      .toBeLessThan(localTransferBlock.indexOf("gcloud compute scp"));
    expect(localTransferBlock).not.toContain("mktemp -d");
    expect(localTransferBlock.indexOf("validate_ovd410_local_archive_parent"))
      .toBeLessThan(localTransferBlock.indexOf('mkdir -- "$OVD410_LOCAL_DIR"'));
    expect(localTransferBlock.indexOf(': > "$OVD410_LOCAL_DIR/profile.tgz"'))
      .toBeLessThan(localTransferBlock.indexOf("gcloud compute scp"));
    expect(localTransferBlock.indexOf('chmod 0600 "$OVD410_LOCAL_DIR/profile.tgz"'))
      .toBeLessThan(localTransferBlock.indexOf("OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='TRUE'"));
    expect(localTransferBlock.indexOf("OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='TRUE'"))
      .toBeLessThan(localTransferBlock.indexOf("gcloud compute scp"));
    expect(provisioningBlock).toContain("validate_ovd410_local_archive_parent()");
    expect(provisioningBlock).toContain(
      'archive_mode="$(ovd410_operator_file_mode "$archive_path")"',
    );
    expect(provisioningBlock).toContain('[[ "$archive_mode" == \'600\' ]]');
    expect(provisioningBlock).toContain("! -L \"$archive_path\"");
    expect(provisioningBlock).toContain("unexpected_entry=\"$(find");
    expect(provisioningBlock).toContain(
      "ovd410-local-archive-preserved=%s\\n",
    );
    expect(seedBlock).not.toContain("OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='FALSE'");
    expect(section.lastIndexOf("OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED='TRUE'"))
      .toBeGreaterThan(section.lastIndexOf("gcloud storage buckets get-iam-policy"));
    expect(section.lastIndexOf("test \"$OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED\" = 'FALSE'"))
      .toBeGreaterThan(section.lastIndexOf("gcloud storage buckets get-iam-policy"));
    expect(section).toContain("shares the dedicated");
    expect(section).toContain("host's IPC namespace");
    expect(section).not.toContain("--shm-size 1g");
    expect(section).toContain("--ssh-flag='-N'");
    expect(section).toContain("--ssh-flag='-L127.0.0.1:6080:127.0.0.1:6080'");
    expect(section).toContain("both exact-image dashboard-classifier lifecycles pass");
    expect(section).toContain("standing confirmation for pre-beta OVD-410");
    expect(section).toContain("chmod 0700 /var/lib/ovd410-credential");
    expect(section).toContain("OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED");
    expect(section).toContain("--lifetime=300s");
    expect(section).toContain("cleanup_ovd410_token_binding");
    expect(section).not.toContain("trap cleanup_ovd410_token_binding EXIT");
    expect(provisioningBlock).toContain(
      'if [[ "${OVD410_TOKEN_BINDING_ADDED:-FALSE}" == \'TRUE\' ]]',
    );
    expect(section.match(/for _attempt in \$\(seq 1 12\)/g)).toHaveLength(1);
    expect(section.match(/for _attempt in \$\(seq 1 24\)/g)).toHaveLength(1);
    expect(section.indexOf("OVD410_WORKER_BINDING_REMOVED='TRUE'\ngcloud storage buckets remove-iam-policy-binding"))
      .toBeGreaterThan(-1);
    expect(provisioningBlock).toContain(
      'if [[ "${OVD410_WORKER_BINDING_REMOVED:-FALSE}" == \'TRUE\' ]]',
    );
    expect(provisioningBlock).toContain('"$worker_binding_restore_code" -ne 0 ||');
    expect(section.indexOf("restore_ovd410_worker_binding() {")).toBeLessThan(
      section.indexOf("trap 'cleanup_ovd410_recovery_ceremony \"$?\"' EXIT"),
    );
    expect(section.lastIndexOf("OVD410_WORKER_BINDING_REMOVED='FALSE'")).toBeGreaterThan(
      section.lastIndexOf("gcloud storage buckets get-iam-policy"),
    );
    for (const line of section.split("\n").filter((l) => l.includes("worker-revocation-check"))) {
      expect(line).not.toContain("OVD410_WORKER_TOKEN");
      expect(line).not.toContain("XOMETRY_PROFILE_SNAPSHOT");
    }
    expect(section).toContain("OVD410_REPOSITORY_BINDING_ADDED='FALSE'");
    expect(section).toContain("for _attempt in $(seq 1 12)");
    expect(section).toContain("sleep 5");
    expect(section.indexOf("add-iam-policy-binding")).toBeLessThan(
      section.indexOf("--lifetime=300s"),
    );
    expect(section.indexOf("cleanup_ovd410_token_binding\nOVD410_TOKEN_BINDING_ADDED='FALSE'")).toBeLessThan(
      section.indexOf("gcloud storage rm --all-versions"),
    );
  }, 20_000);

  it("retries the worker revocation proof until a 403 and fails closed without echoing the token", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const start = source.indexOf("# IAM grants and revocations propagate asynchronously.");
    const end = source.indexOf("unset OVD410_WORKER_TOKEN OVD410_BUCKET_ENCODED", start);
    expect(start).toBeGreaterThan(-1);
    const loop = source.slice(start, end);
    const run = (statuses) => {
      const script = [
        "set -euo pipefail",
        "sleep() { :; }",
        'counter="$(mktemp)"; printf 0 > "$counter"',
        `statuses=(${statuses.join(" ")})`,
        "gcloud() { printf '%s' 'synthetic-secret-token'; }",
        'curl() { cat >/dev/null; local n; n="$(cat "$counter")"; printf \'%s\' $((n+1)) > "$counter"; printf \'%s\' "${statuses[$n]:-200}"; }',
        "OVD410_BUCKET_ENCODED=b OVD410_OBJECT_ENCODED=o",
        loop,
        "echo passed",
      ].join("\n");
      return spawnSync("bash", ["-c", script], { encoding: "utf8" });
    };
    const ok = run(["200", "200", "403"]);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("passed");
    expect(ok.stderr).toContain("worker-revocation-check attempt=1/24 reason=status-200");
    expect(ok.stderr).not.toContain("synthetic-secret-token");
    const fail = run(Array(30).fill("200"));
    expect(fail.status).toBe(1);
    expect(fail.stdout).not.toContain("passed");
    expect(fail.stderr).toContain("STOP: worker-revocation-check failed after 24 attempts; last=200");
    expect(fail.stderr).not.toContain("synthetic-secret-token");
  });

  it("rejects metadata-only image trust and launches only the approved digest", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const section = source.slice(
      source.indexOf("### Full credential recovery ceremony"),
      source.indexOf("## Cost envelope"),
    );
    const fullRecoveryBlock = [...section.matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1])
      .find(
        (block) =>
          block.includes("ovd420-recovery-egress-control launch") &&
          block.includes("full-recovery"),
      );
    const directory = await mkdtemp(join(tmpdir(), "ovd410-approved-image-"));
    const bin = join(directory, "bin");
    const launchMarker = join(directory, "launch-marker");
    const approvedImage = `us-west1-docker.pkg.dev/overdrafter-worker-9133/cloud-run-source-deploy/qualified@sha256:${"a".repeat(64)}`;
    const differentImage = `us-west1-docker.pkg.dev/overdrafter-worker-9133/cloud-run-source-deploy/qualified@sha256:${"c".repeat(64)}`;
    const policyDigest = "b".repeat(64);
    try {
      await mkdir(bin);
      await writeFile(
        join(bin, "curl"),
        "#!/usr/bin/env bash\nprintf '%s\\n' \"$HOST_IMAGE\"\n",
      );
      await writeFile(
        join(bin, "sudo"),
        "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >\"$LAUNCH_MARKER\"\n",
      );
      await chmod(join(bin, "curl"), 0o700);
      await chmod(join(bin, "sudo"), 0o700);

      const rejected = spawnSync("bash", ["-c", fullRecoveryBlock], {
        encoding: "utf8",
        input: `${approvedImage}\n${policyDigest}\n`,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          HOST_IMAGE: differentImage,
          LAUNCH_MARKER: launchMarker,
        },
      });
      expect(rejected.status).toBe(1);
      await expect(stat(launchMarker)).rejects.toMatchObject({ code: "ENOENT" });

      const accepted = spawnSync("bash", ["-c", fullRecoveryBlock], {
        encoding: "utf8",
        input: `${approvedImage}\n${policyDigest}\n`,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          HOST_IMAGE: approvedImage,
          LAUNCH_MARKER: launchMarker,
        },
      });
      expect(accepted.status, accepted.stderr).toBe(0);
      expect(await readFile(launchMarker, "utf8")).toContain(approvedImage);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("compensates resources while preserving the only pre-verification archive", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const section = source.slice(
      source.indexOf("## Exact-runtime recovery through the fixed path"),
      source.indexOf("## Cost envelope"),
    );
    const provisioningBlock = [...section.matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1])
      .find(
        (block) =>
          block.includes("gcloud services enable iap.googleapis.com") &&
          block.includes("gcloud compute instances create"),
      );
    const compensationStart = provisioningBlock.indexOf(
      "OVD410_RECOVERY_TEARDOWN_REQUIRED='TRUE'",
    );
    const firstMutation = provisioningBlock.indexOf(
      "gcloud services enable iap.googleapis.com",
    );
    const compensationPreamble = provisioningBlock.slice(
      compensationStart,
      firstMutation,
    );
    const directory = await mkdtemp(join(tmpdir(), "ovd410-compensation-"));
    const bin = join(directory, "bin");
    const teardownMarker = join(directory, "teardown-marker");
    const localArchiveDirectory = join(directory, "local-archive");
    try {
      await mkdir(bin);
      await writeFile(
        join(bin, "node"),
        "#!/usr/bin/env bash\nprintf '%s\\n' teardown >\"$TEARDOWN_MARKER\"\n",
      );
      await chmod(join(bin, "node"), 0o700);
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        OVD410_IAP_INITIAL_STATE: "DISABLED",
        OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED: "TRUE",
        TEARDOWN_MARKER: teardownMarker,
      };
      const resourceFailure = spawnSync(
        "bash",
        ["-c", `set -euo pipefail\n${compensationPreamble}\nexit 17`],
        { encoding: "utf8", env },
      );
      expect(resourceFailure.status, resourceFailure.stderr).toBe(17);
      expect(await readFile(teardownMarker, "utf8")).toBe("teardown\n");

      await mkdir(localArchiveDirectory, { mode: 0o700 });
      await chmod(localArchiveDirectory, 0o700);
      await writeFile(join(localArchiveDirectory, "profile.tgz"), "credential");
      await chmod(join(localArchiveDirectory, "profile.tgz"), 0o600);
      const archiveFailure = spawnSync(
        "bash",
        [
          "-c",
          `set -euo pipefail
${compensationPreamble}
OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'
OVD410_LOCAL_DIR="$TEST_LOCAL_ARCHIVE_DIR"
validate_ovd410_local_archive_target
OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='TRUE'
exit 19`,
        ],
        {
          encoding: "utf8",
          env: { ...env, TEST_LOCAL_ARCHIVE_DIR: localArchiveDirectory },
        },
      );
      expect(archiveFailure.status, archiveFailure.stderr).toBe(2);
      expect(archiveFailure.stderr).toContain(
        `ovd410-local-archive-preserved=${localArchiveDirectory}\n`,
      );
      expect(archiveFailure.stderr).not.toContain("credential");
      expect(
        await readFile(join(localArchiveDirectory, "profile.tgz"), "utf8"),
      ).toBe("credential");

      const verifiedCleanup = spawnSync(
        "bash",
        [
          "-c",
          `set -euo pipefail
${compensationPreamble}
OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'
OVD410_LOCAL_DIR="$TEST_LOCAL_ARCHIVE_DIR"
validate_ovd410_local_archive_target
OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='TRUE'
OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED='TRUE'
exit 0`,
        ],
        {
          encoding: "utf8",
          env: { ...env, TEST_LOCAL_ARCHIVE_DIR: localArchiveDirectory },
        },
      );
      expect(verifiedCleanup.status, verifiedCleanup.stderr).toBe(1);
      await expect(stat(localArchiveDirectory)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects insecure or ambiguous local archive preservation targets", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const section = source.slice(
      source.indexOf("## Exact-runtime recovery through the fixed path"),
      source.indexOf("## Cost envelope"),
    );
    const provisioningBlock = [...section.matchAll(/```bash\n([\s\S]*?)```/g)]
      .map((match) => match[1])
      .find(
        (block) =>
          block.includes("gcloud services enable iap.googleapis.com") &&
          block.includes("gcloud compute instances create"),
      );
    const compensationStart = provisioningBlock.indexOf(
      "OVD410_RECOVERY_TEARDOWN_REQUIRED='TRUE'",
    );
    const firstMutation = provisioningBlock.indexOf(
      "gcloud services enable iap.googleapis.com",
    );
    const compensationPreamble = provisioningBlock.slice(
      compensationStart,
      firstMutation,
    );
    const directory = await mkdtemp(join(tmpdir(), "ovd410-archive-targets-"));
    const modeDirectory = join(directory, "mode-0644");
    const symlinkDirectory = join(directory, "symlink-target");
    const unexpectedDirectory = join(directory, "unexpected-entry");
    const symlinkSource = join(directory, "symlink-source");
    try {
      await chmod(directory, 0o700);
      const runValidation = (target) => spawnSync(
        "bash",
        [
          "-c",
          `set -euo pipefail
${compensationPreamble}
OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'
OVD410_LOCAL_DIR="$TEST_LOCAL_ARCHIVE_DIR"
validate_ovd410_local_archive_target
printf '%s\\n' accepted`,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            OVD410_IAP_INITIAL_STATE: "DISABLED",
            OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED: "TRUE",
            TEST_LOCAL_ARCHIVE_DIR: target,
          },
        },
      );

      await mkdir(modeDirectory, { mode: 0o700 });
      await writeFile(join(modeDirectory, "profile.tgz"), "synthetic");
      await chmod(join(modeDirectory, "profile.tgz"), 0o644);
      const insecureMode = runValidation(modeDirectory);
      expect(insecureMode.status).toBe(1);
      expect(insecureMode.stdout).not.toContain("accepted");

      await mkdir(symlinkDirectory, { mode: 0o700 });
      await writeFile(symlinkSource, "synthetic");
      await chmod(symlinkSource, 0o600);
      await symlink(symlinkSource, join(symlinkDirectory, "profile.tgz"));
      const symlinkTarget = runValidation(symlinkDirectory);
      expect(symlinkTarget.status).toBe(1);
      expect(symlinkTarget.stdout).not.toContain("accepted");

      await mkdir(unexpectedDirectory, { mode: 0o700 });
      await writeFile(join(unexpectedDirectory, "profile.tgz"), "synthetic");
      await chmod(join(unexpectedDirectory, "profile.tgz"), 0o600);
      await writeFile(join(unexpectedDirectory, "unexpected"), "synthetic");
      const unexpectedEntry = runValidation(unexpectedDirectory);
      expect(unexpectedEntry.status).toBe(1);
      expect(unexpectedEntry.stdout).not.toContain("accepted");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a classifier payload hash mismatch before staging", async () => {
    const source = await readFile("docs/workflows/ovd410-stable-egress.md", "utf8");
    const gateStart = source.indexOf("OVD410_CLASSIFIER_ACTUAL_SHA256=\"$(");
    const gateEnd = source.indexOf("# Stage only the already-hashed bytes.", gateStart);
    const hashGate = source.slice(gateStart, gateEnd);
    const payload = "readonly OVD410_RECOVERY_MODE=classifier-only";
    const approvedHash = sha256Hex(`${payload}\n`);
    const runGate = (approved) => spawnSync(
      "bash",
      [
        "-c",
        `set -euo pipefail
OVD410_CLASSIFIER_PAYLOAD="$TEST_PAYLOAD"
OVD410_CLASSIFIER_PAYLOAD_SHA256="$TEST_APPROVED_HASH"
${hashGate}
printf '%s\\n' 'staging_allowed'`,
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          TEST_APPROVED_HASH: approved,
          TEST_PAYLOAD: payload,
        },
      },
    );

    expect(gateStart).toBeGreaterThan(-1);
    expect(gateEnd).toBeGreaterThan(gateStart);
    const accepted = runGate(approvedHash);
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toBe("staging_allowed\n");

    const rejected = runGate("0".repeat(64));
    expect(rejected.status).toBe(1);
    expect(rejected.stdout).toBe("");
  });
});
