We share a few meeting rooms and keep double-booking them. Build me a command line tool for the bookings, in Node.js 22 with no packages to install. I run it as `node rooms.js <command> ...`. All bookings live in the file `bookings.json` in the folder I run it from. If the file is not there yet, there are no bookings.

Times are written like `2026-03-02T09:00`. They are plain local times; please ignore time zones and clock changes.

**Add a booking**

`node rooms.js add --room Blue --title "Team sync" --start 2026-03-02T09:00 --end 2026-03-02T10:00`

prints `Booked 1`, where 1 is the number of the booking. Numbers go up by one and are never used again, even after a booking is cancelled. A booking has to end after it starts, and it may run past midnight.

A booking can repeat: `--repeat daily`, `--repeat weekly` or `--repeat monthly`, together with `--count N` for how many times in total (2 to 100). All of them are one booking with one number. Monthly means the same day of each month; in a month that does not have that day it falls on the last day of that month, so 31 January is followed by 28 February and then 31 March.

If any part of a new booking overlaps an existing one in the same room, nothing is booked. It prints `Conflict with 3 on 2026-03-09T09:00`, naming the booking in the way and when that one starts. If there are several, name the one that starts earliest. A booking may start at the exact moment another one ends. A repeating booking may not overlap itself either; treat that as wrong input.

**List**

`node rooms.js list --from 2026-03-01 --to 2026-03-31` prints what takes place on those days, both days included, one line for each time it takes place, like

`2026-03-02T09:00 2026-03-02T10:00 Blue 1 Team sync`

sorted by start and then by room. Something that runs past midnight is shown if any part of it falls in those days. `--room Blue` shows only that room. If there is nothing to show it prints nothing.

**Cancel**

`node rooms.js cancel 1` cancels the whole booking and prints `Cancelled 1`. `node rooms.js cancel 1 --on 2026-03-09` cancels only the time that starts on that day and prints `Cancelled 1 on 2026-03-09`. The time that is freed can be booked again. When every time of a booking has been cancelled this way, the booking is gone.

**Find a free time**

`node rooms.js free --room Blue --date 2026-03-02 --minutes 45` prints the earliest free slot of that length between 08:00 and 18:00 on that day, like `2026-03-02T10:00`, or `No free slot`.

**When something is wrong**

For wrong input (an unknown command or option, a missing one, a date that does not exist, an unknown booking number and so on) print a message on standard error, print nothing on standard output, exit with code 2, and leave the bookings as they were. A conflict goes to standard output with exit code 1. If `bookings.json` is damaged and cannot be read, say so on standard error, exit with code 2, and do not overwrite it.

Room names are the same room whatever the capital letters: `blue` and `Blue` are one room. Show the name the way it was written when that room was first booked.

Please include tests and a short README.
