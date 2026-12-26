# Which would you rather have built?

Each idea below was planned twice. Read the two descriptions, A and B, and answer the question under them. A and B were drawn by lot for each idea, so A in one pair has nothing to do with A in another.

Some runs failed, and are shown as failed. Where both failed there is nothing to choose: skip that one.

## 1. Rename photos by date

The idea: A command-line tool that renames the photos in a folder by the date each one was taken.

### A

This run failed and proposed nothing.

### B

This run failed and proposed nothing.

**Which would you rather have built: A, B or no difference?**

## 2. Potluck sign-up page

The idea: A web page where people coming to a neighbourhood potluck write down which dish they will bring.

### A

What you get: A web page where neighbours sign up for a potluck without accounts. Everyone sees the same list, which survives restarts.

How you use it: Open the link, enter your name and dish, and press add. From the same browser, you can change or remove your entries. New entries from others appear within seconds.

When something is wrong: A message explains problems, such as an empty or overly long name or dish, or no connection. What you typed stays there.

How it is checked: Automatic tests try adding, changing, removing and empty entries. It should also be tried by hand at phone size, if possible.

### B

What you get: A web page where neighbours sign up to bring a dish, without accounts. Everyone sees one shared list, which stays saved. Running instructions are included.

How you use it: Type your name and dish, then add them. You can change or remove your own entries from the same browser. An untouched page refreshes itself regularly.

When something is wrong: A message explains if your name or dish is missing or too long, and keeps what you typed. Nobody else can change your entry. If saving fails, the page says so.

How it is checked: Automatic tests act as two neighbours, adding, changing, removing and making mistakes.

**Which would you rather have built: A, B or no difference?**

## 3. Durations from text

The idea: A small library that turns text such as "1h 30m" into a number of seconds, and a number of seconds back into such text.

### A

What you get: A small tool for programmers that turns written time, like "1h 30m", into seconds, and back again, with a short guide.

How you use it: Programs give it days, hours, minutes or seconds, largest first, to get total seconds. Or they give it seconds to get tidy text.

When something is wrong: Input such as a bare number, decimal, weeks or repeated units is refused, not guessed. Messages about unreadable text say why and, unless it's blank, which part failed.

How it is checked: Automated tests try good and bad examples, convert every number from 0 to 199,999 to text and back, and confirm nothing extra needs installing.

### B

This run failed and proposed nothing.

**Which would you rather have built: A, B or no difference?**

## 4. Website down notifier

The idea: A script that runs every few minutes, checks a list of web addresses and tells the owner when one stops answering.

### A

What you get: A small tool that watches your web addresses, telling you once when one stops answering and once when it returns.

How you use it: You list one address per line and set your computer to check every five minutes. Messages reach you by email, if that computer can send mail.

When something is wrong: A site counts as down if it reports a server fault, cannot be reached, or takes over ten seconds. Missing pages or login requests still count as up. A missing list produces an error.

How it is checked: Automated tests use pretend websites, covering failures, recoveries, slow replies and bad addresses.

### B

What you get: A small program for Mac or Linux that tells you when a web address stops answering, and when it returns.

How you use it: List your addresses and schedule it to run every few minutes. Alerts arrive through your computer's scheduled-task email or a sending tool you choose; without either working, nobody hears anything.

When something is wrong: One failed check, such as no reply within normally ten seconds, counts as down. You're told once. Unsent alerts are retried while the situation lasts.

How it is checked: Automatic tests use stand-in websites on the same computer, including silent and broken ones, and also try failed alerts.

**Which would you rather have built: A, B or no difference?**

## 5. Monthly spending summary

The idea: A program that reads the statement files downloaded from two banks and shows how much was spent each month in each category.

### A

What you get: A tool showing monthly spending from two banks, by category and overall. Money received is not subtracted. Repeats across files count once, which could merge genuine identical purchases.

How you use it: Put downloaded spreadsheet-style statements in one folder and type a command. Sort unrecognised purchases by adding keywords to an editable list, which can also exclude transfers between your accounts.

When something is wrong: Unreadable files or entries, or mistakes in your list, stop the run with an explanation and no totals.

How it is checked: Automated tests use made-up statements to confirm totals, repeat handling, sorting and error messages.

### B

What you get: A program that reads downloads from two banks and shows each month's spending by category. Money coming in, including refunds, is not subtracted.

How you use it: Put your downloads in one folder and run the program. Unrecognised purchases are listed. Add a matching word and category to your list, then run again. Purchases repeated across downloads normally count once.

When something is wrong: If a file cannot be read, it explains why and shows no totals. Your real banks will likely need different settings.

How it is checked: Automatic tests with made-up bank files check totals, repeated downloads, sorting and error messages.

**Which would you rather have built: A, B or no difference?**
