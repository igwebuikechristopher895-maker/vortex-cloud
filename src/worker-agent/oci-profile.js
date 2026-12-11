const boundedInteger = (value, min, max, name) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`invalid_${name}`);
  return value;
};

/**
 * Resource values are translated into OCI Linux resources/cgroup settings by
 * containerd's OCI runtime. CPU is expressed in millicores; memory in MiB.
 */
export function buildOciResourceProfile(input = {}, defaults = {}) {
  const cpuMillicores = boundedInteger(input.cpuMillicores ?? defaults.cpuMillicores ?? 500, 100, 64000, "cpu_millicores");
  const memoryMiB = boundedInteger(input.memoryMiB ?? defaults.memoryMiB ?? 512, 64, 262144, "memory_mib");
  const pidsLimit = boundedInteger(input.pidsLimit ?? defaults.pidsLimit ?? 256, 32, 32768, "pids_limit");
  const cpuPeriod = 100000;
  const cpuQuota = Math.max(1000, Math.floor(cpuMillicores * cpuPeriod / 1000));
  return Object.freeze({
    version: "oci-linux-resources-v1",
    cpu: { period: cpuPeriod, quota: cpuQuota, shares: Math.max(2, Math.min(262144, Math.floor(cpuMillicores * 1024 / 1000))) },
    memory: { limit: memoryMiB * 1024 * 1024, swap: memoryMiB * 1024 * 1024 },
    pids: { limit: pidsLimit },
    requested: { cpuMillicores, memoryMiB, pidsLimit }
  });
}
