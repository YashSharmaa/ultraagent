#!/bin/sh
# The runner's data disk: XFS with project quotas, so a machine's volume can be given a size the
# kernel holds (SR5, HX69; not set yet: volumes are made with labels only). A stock droplet's disk is ext4 with no project quotas, so the runner's image
# carries an XFS data partition, or the runner gets a Volume for it. Run once, as root. Safe to run
# again: it changes nothing that is already right.
#
#   sh xfs-quota.sh /dev/disk/by-id/scsi-0DO_Volume_oi-compute
set -eu

device="${1:?name the data disk}"
mount_point=/var/lib/oi-compute

if ! blkid -t TYPE=xfs "$device" >/dev/null 2>&1; then
  mkfs.xfs -f -n ftype=1 "$device"
fi
mkdir -p "$mount_point"
if ! grep -q " $mount_point " /etc/fstab; then
  printf '%s %s xfs defaults,noatime,pquota 0 2\n' "$device" "$mount_point" >>/etc/fstab
fi
mountpoint -q "$mount_point" || mount "$mount_point"

# Without project quota accounting a volume's size is a wish, so stop here rather than run on it.
if ! xfs_quota -x -c 'state -p' "$mount_point" | grep -q 'Accounting: ON'; then
  echo "Project quotas are not on for $mount_point." >&2
  exit 1
fi

# Docker's data root, and the vault's working folder, which only the control service reads.
mkdir -p "$mount_point/docker" "$mount_point/spool"
chmod 0700 "$mount_point/spool"
