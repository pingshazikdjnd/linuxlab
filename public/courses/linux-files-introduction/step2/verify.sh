#!/bin/sh
[ -f /etc/my-second-file ] && grep -q 'amazing' /etc/my-second-file
