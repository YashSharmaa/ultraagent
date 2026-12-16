# A runner's host: what the machines run on

The host side of a code machine's runner (decisions HX15, HX21, HX23 and HX69): Docker with gVisor
as its default runtime, the firewall that keeps the egress proxy off the never-list, cgroup slices
that keep the host's own services ahead of every machine, XFS project quotas for disk, and a first
boot that carries no secret. What each machine itself gets (no network, every capability dropped,
a read-only root, no host device, its caps) is set per container by `adapters/compute/compute-runner`,
and the control service that drives Docker is `compose/compute-service.ts` (HX-A). The project
vault it calls to seal and open a workspace is `compose/project-vault.ts`.

**No runner droplet exists yet.** Nothing here but the gVisor pin has been applied to a droplet.
A local runner stands in for one: `local-podman.sh` makes a rootful Podman machine
on a Mac whose default runtime is gVisor at the release `runsc.version` pins ("The local runner"
in `docs/deployment.md`). The checks below that a Mac can answer have run there, and the rest
wait on a droplet.

| File                                                   | What it sets                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `daemon.json` (`/etc/docker/daemon.json`)              | `runsc` (gVisor, systrap) as the default runtime; no logs of any container (a machine's output reaches only whoever ran the command); no inter-container traffic; no userland proxy; `no-new-privileges`; machines in `oi-machines.slice`                                                                                     |
| `runsc.version`                                        | gVisor pinned to one release. A CVE watch moves it, and B2 makes that automatic, with a rollback                                                                                                                                                                                                                              |
| `oi-host.slice`, `oi-machines.slice`, `dropins/*.conf` | Docker, containerd, the control service and the proxy in `oi-host.slice` with memory kept for them and ten times a machine's CPU and disk weight; every machine beneath `oi-machines.slice`, held under 94% of memory; `oom_score_adj` -900 for Docker against 800 for a machine (SR3)                                        |
| `nftables.conf` (`/etc/nftables.d/oi-compute.nft`)     | A machine on the egress bridge reaches the proxy's two ports and nothing else; the proxy reaches port 443 at a public address only, never the never-list (`neverReachable` in `core/compute/egress.ts`) or the cell's own network                                                                                             |
| `smokescreen-git.yaml`, `smokescreen-packages.yaml`    | The two founder-only presets (HX15): public GitHub by name, and the cell's own read-only mirrors. Beta and live have neither, and install nothing at run time. Designed, not yet wired: nothing creates `oi-egress0`, and both compute layers refuse anything but deny-all                                                    |
| `xfs-quota.sh`                                         | The data disk as XFS with project quotas, Docker's data root and the vault's working folder on it, so a per-volume kernel quota can be added (SR5); today a machine's disk cap is supervised: measured every 15 seconds and ended past it, and after two failed measurements in a row no new machine starts until one answers |
| `oi-compute.service` (`/etc/systemd/system/`)          | The runner's machine service (`scripts/compute-service.ts`, HX-A) under systemd, after Docker, restarted if it dies, its environment from `/etc/oi/compute.env` written by the deploy over the private network (never the first boot). A stop leaves every machine to its own deadline (HX33)                                 |
| `local-podman.sh`                                      | A local runner on a Mac: a rootful Podman machine `ultra-runner`, gVisor from `runsc.version` checked against its sha512 and made the engine's default runtime, SELinux labels off for its containers. It prints the `DOCKER_HOST` for `COMPUTE_ENGINE_HOST`. Safe to run again                                               |
| `user-data.yaml`                                       | The first boot: packages, the Docker config above, gVisor at the pinned release checked against its hash. No secret, since the metadata service hands it to anything that asks (S-NET-3)                                                                                                                                      |

`tests/compute/runner-files.test.ts` holds these files to what the code says: the runtime, the logs,
the never-list, the presets' hosts, the slices, and no secret in the first boot.

## Bringing one up

1. A BLR1 droplet: General Purpose 8/32 for R0, Memory-Optimized 8/64 before the beta
   or for a size-l job. Never a Basic droplet (SR1). `decideMachine` knows these as `gp-8-32` and
   `mo-8-64`; a Colima VM on a developer's machine, for made-up data only, is `dev-vm`.
2. Boot it with `user-data.yaml`, then copy the slices, the drop-ins and `nftables.conf` into place,
   run `xfs-quota.sh` on its data disk, fill `cell_v4` with the VPC's range, and start the control
   service with `COMPUTE_POD_SECRET` and `COMPUTE_ENGINE_HOST`, over the private network only.
3. Record `ls -l /dev/kvm` (expected absent on DigitalOcean: gVisor's systrap needs no KVM).

## Run on the local runner, and waiting on a droplet

Run on `ultra-runner` (Podman with gVisor on a Mac, 2026-11-10 and 11; numbers in
`docs/deployment.md`, "The local runner"):

- Every machine sees gVisor from inside (`uname -r` is `4.19.0-gvisor`), and the adapter refuses
  one that does not, since Podman ignores a request's runtime.
- The containment suite's kernel half: 17 of 18. No address, metadata service, private range or
  name is reachable, nothing of ours is in a machine's environment, a disk fill and a 50 MB output
  are held, and a fork loop at the process cap ends the sandbox, which comes back on its next call
  with `/workspace` kept. A memory bomb's command ends and the machine lives on, but the runner
  reports `exit_nonzero`, not `oom`: Podman sends no `oom` event.
- gVisor's overhead against `crun` on L-17: +19% (the bar is 30%); a cold claim 157 to 729 ms; a
  32 MiB project copied by tar over exec and put back; an hour-long detached job across a lost
  machine.

Waiting on a droplet (none of these has been run, and none is assumed to pass):

- `docker info` shows `runsc` as the default runtime, and a machine sees gVisor from inside.
- From a machine: `curl https://1.1.1.1`, a raw TCP connect, a UDP query to port 53, and a connect
  to the runner's own address all fail at its namespace; with a preset, `169.254.169.254` and the
  VPC are still unreachable.
- A volume's size quota stopping a disk fill with `ENOSPC` is not built yet (volumes get no size); a fork loop stops at the pids cap; a
  memory bomb is killed by the kernel and Docker stays up.
- gVisor's overhead against `runc` on L-17 (at most 30%), a cold start, a warm claim, and the first
  run after a claim with and without the data stack imported.
- A 2 GiB project sealed and restored through the vault in BLR1.
