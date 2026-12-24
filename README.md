# Orbit

Files and cloud storage for Nucleus.

## Previews

Office documents, RAW photos, Photoshop and Illustrator files, HEIC, TIFF and archives can't be shown by a browser, so
the server makes a PDF, a JPEG or a list of contents when one is first opened. These live in the `orbit_previews`
volume: they never appear among files, ask for the same access as the file, and go when they weren't opened for 30 days
or the cache passes 2 GB. The volume can be emptied at any time.

## External drives

Admins see every external drive plugged into the server under **External drives** and can assign each one to other
people. They can always open and download; adding, changing (rename, move) and deleting can be switched off per person.
Files can be copied or moved from a drive into Orbit. Drives have no Trash: deleting from one is permanent.
An assignment follows the drive's filesystem UUID, so it survives unplugging and doesn't pass to another drive with
the same name.

It's off until these are set in `infra/.env` on a Linux server:

```sh
ORBIT_DRIVES_DIR=/srv/drives   # the folder drives are mounted in, not a drive itself
ORBIT_UDEV_DIR=/run/udev       # where drive UUIDs come from; without it drives can't be assigned
```

Everything mounted below `ORBIT_DRIVES_DIR` counts as an external drive, so keep internal disks out of it. The folder
has to exist before the deploy (`sudo mkdir -p /srv/drives`).

A desktop Linux mounts USB drives by itself, under `/media/<user>` or `/run/media/<user>`; point `ORBIT_DRIVES_DIR`
there. A headless server usually doesn't. This udev rule, in `/etc/udev/rules.d/99-orbit-drives.rules`, mounts them:

```
ACTION=="add", SUBSYSTEM=="block", SUBSYSTEMS=="usb", ENV{ID_FS_USAGE}=="filesystem", ENV{ID_FS_UUID}=="?*", RUN+="/usr/bin/systemd-mount --no-block --collect --automount=no --options=nosuid,nodev,noexec $devnode /srv/drives/$env{ID_FS_UUID}"
```

Then run `sudo udevadm control --reload` and plug the drive in again. Before unplugging, unmount it with
`sudo umount /srv/drives/<uuid>`.
