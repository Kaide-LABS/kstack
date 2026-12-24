Build me a small command line tool that works out who owes whom after a group trip. Use Node.js 22 with no packages to install.

I run it as `node split.js expenses.csv`. The file starts with the header line `payer,amount,for,note`, and each line after it is one expense:

- `payer` is the person who paid.
- `amount` is in euros, for example `12`, `12.5` or `12.50`. It must be more than zero and have at most two decimals.
- `for` is the people who share the cost, separated by semicolons, for example `Ana;Ben;Cleo`. If it is empty, everybody who appears anywhere in the file shares it. The payer only pays a share if they are listed.
- `note` is free text. It can be left empty, and it may contain commas when it is wrapped in double quotes, the way spreadsheets export it.

Each expense is shared equally to the cent. When it does not divide evenly, the leftover cents go one each to the people who come first in alphabetical order, so 10.00 for Ana, Ben and Cleo is 3.34, 3.33 and 3.33.

It prints the payments that settle everything, one per line, like `Ben pays Ana 12.50`, sorted by the name of the person paying and then by the name of the person receiving. If nobody owes anything it prints `Nothing to settle`. After the payments everyone must be exactly even, and there must never be more payments than the number of people minus one.

With `--balances` it prints one line per person instead, in alphabetical order, like `Ana +12.50`, `Ben -12.50` or `Cleo 0.00`. A plus means the person should get money back.

Names are the same person only if they are spelled the same, but spaces around a name do not matter. Blank lines are ignored. If a line is wrong, for example a bad amount or no payer, print a message on standard error that includes the line number in the file (the header is line 1), print nothing on standard output, and exit with code 1. Do the same, without a line number, when the file cannot be read.

Please include tests and a short README.
