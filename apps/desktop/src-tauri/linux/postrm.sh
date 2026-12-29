#!/bin/sh
# Only the link from postinst.sh: a real /usr/bin/desk is the first Desk.
set -e
case "$1" in
  remove | purge)
    if [ "$(readlink /usr/bin/desk 2>/dev/null)" = desk-2 ]; then rm -f /usr/bin/desk; fi
    ;;
esac
exit 0
