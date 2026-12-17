#!/bin/sh
mkdir -p /var /etc /root
printf 'temporary-junk-asset\n' > /var/dont-need-this.png
rm -f /root/my-new-file /etc/my-second-file
