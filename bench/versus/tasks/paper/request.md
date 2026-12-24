I want to practise with pretend money in mizan before I ever risk real money. Please add a paper portfolio: a book in which I record pretend trades by hand, at the prices mizan has already downloaded. It is one new command, `mizan paper <action>`. It must never go to the network, and it must follow the rules mizan already has: only spot buying and selling of tokens that pass mizan's own screening, no borrowing, and costs on every trade.

Each book is one file, named with `--book PATH` (you choose the format). Prices are the daily closing prices in the mizan database, named with `--db-path PATH`. Days are written like `2026-01-31`.

**Actions**

- `mizan paper open --book B --cash 10000 --date 2026-01-01` starts a new book with that much cash. It never replaces a file that is already there.
- `mizan paper buy --book B --db-path DB --date D --token BTC --spend 500` buys BTC for exactly 500 of cash, costs included.
- `mizan paper sell --book B --db-path DB --date D --token BTC --quantity 0.5` sells that quantity. `--all` instead of `--quantity` sells everything held of that token.
- `mizan paper deposit --book B --date D --amount 100` and `mizan paper withdraw --book B --date D --amount 100` move cash in and out.
- `mizan paper void --book B --entry 3` takes entry 3 out, for when I made a mistake.
- `mizan paper history --book B` lists the entries.
- `mizan paper status --book B --db-path DB` shows where the book stands. `--date D` shows where it stood at the end of that day.
- `mizan paper report --book B --db-path DB --output-path report.html` writes the status and the history to one HTML page that needs nothing else. It takes `--date` too.

**Trades.** A trade happens at the closing price of its day, made worse by the same slippage rate and the same taker fee rate that `crypto-pipeline` uses by default: a buyer pays the closing price × (1 + slippage) × (1 + fee) for each unit, and a seller gets the closing price × (1 − slippage) × (1 − fee). A token without a price on exactly that day cannot be traded on that day. A token that does not pass the screening, or that mizan does not know, cannot be bought, and the message says why. You cannot spend or withdraw more cash than there is, or sell more than you hold.

**Entries** are numbered from 1 in the order they are recorded; opening the book is entry 1. An entry may not have an earlier day than the entry before it. After `void` the other entries keep their numbers, and a number is not used again. A void is refused when the entries that are left would no longer be possible, for example a sale of something that was then never bought. Entry 1 cannot be taken out.

**Gains.** When part of a holding is sold, the units bought first are sold first. The realised gain of a sale is the cash received minus what those units cost when they were bought, costs included in both.

**Status** has the cash, each holding, the realised gain so far, the total value and the total gain. With `--json`, `status` prints one JSON object and nothing else:

- `date`: the day asked for, or the day of the last entry if none was given
- `cash`, `realised_gain`, `unrealised_gain`
- `holdings`: a list in alphabetical order of `token`, `quantity`, `cost` (what the units still held cost), `price`, `price_date`, `value` and `unrealised_gain` (value minus cost)
- `total_value`: the cash plus the value of the holdings
- `paid_in`: the opening cash plus deposits minus withdrawals
- `total_gain`: the total value minus what was paid in

A holding is valued at the closing price of that day, or at the last one before it if there is none, and `price_date` says which day that was. Only entries up to and including the day asked for count. A token that was sold completely is not listed. A day before the book was opened is refused.

`history --json` prints one JSON object with `entries`, a list in order, each with `entry`, `date`, `kind` (`open`, `buy`, `sell`, `deposit` or `withdraw`), `cash_change` (negative when cash goes out), and for trades `token`, `quantity`, `price` (the closing price used) and for sales `realised_gain`. Numbers in JSON are not rounded. Without `--json` both commands print something easy to read.

When something is refused or wrong, print a message on standard error, nothing on standard output, exit with a non-zero code, and leave the book exactly as it was. Amounts and quantities must be more than zero.

Please add tests and a section in the README.
