# Moving the backup job

The nightly backup now starts at 2:00 instead of midnight. At midnight it ran into
the billing export, and on 3 of the last 30 nights both were killed for memory.

I tried a smaller batch size first. It helped, but the backup then took four hours
and was still running when people logged in — so I moved it.

Two things to know:

- Restores work as before. I tested one from Tuesday's backup.
- The robust standard errors in the usage report will shift a little, because the
  report now reads a copy that is two hours newer.

The backup may still fail on nights with a very large export. If it does, you'll get
an email, and running `make backup` by hand is safe at any time.
