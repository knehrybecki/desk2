#!/bin/sh
# Up to 2.0.21 the program was /usr/bin/desk, the same file as in the first Desk (package `desk`). Terminals that
# outlive the update still call that path before every tool of their agent and stop the tool when it is not there.
# The link belongs to no package, so the first Desk can be installed over it.
set -e
if [ "$1" = configure ] && [ -n "$2" ] && dpkg --compare-versions "$2" lt 2.0.22 \
  && [ ! -e /usr/bin/desk ] && [ ! -L /usr/bin/desk ]; then
  ln -s desk-2 /usr/bin/desk
fi
exit 0
