I want a small spreadsheet I can use from the terminal and from scripts. Please build it in Node.js 22 with no packages to install. I run it as `node sheet.js <file> <command> ...`, where `<file>` is where the sheet is kept (you choose the format). A file that does not exist is an empty sheet, and it is created by the first change.

**Cells.** Columns are A to Z and then AA to ZZ, rows are 1 to 9999. Small letters are accepted everywhere, so `b2` is `B2`. A cell holds what was typed: a number such as `12`, `-3.5` or `1e3`, a formula when it starts with `=`, and text otherwise. Typing an empty text clears the cell.

**Commands**

- `set A1 "=B1*2"` puts something in a cell. It prints nothing.
- `get A1` prints the value of the cell. An empty cell prints an empty line.
- `formula A1` prints what the cell holds, the formula if it is one. An empty cell prints an empty line.
- `show` prints the values as CSV, from A1 to the last used row and the last used column. An empty sheet prints nothing. `show --formulas` prints what the cells hold instead of the values.
- `import data.csv` replaces the whole sheet with the CSV file, reading each field as if it were typed.
- `copy A1:B3 D1` copies a block so that its top left corner lands on D1. `copy A1 B1:B10` fills a single cell into every cell of a block. References in copied formulas move along, as in any spreadsheet.
- `insert-row 3` adds an empty row above row 3, `delete-row 3` removes row 3, and `insert-col C` and `delete-col C` do the same for columns. Every formula in the sheet keeps pointing at the same cells it pointed at before.
- `undo` takes back the last change (`set`, `import`, `copy`, and the row and column commands), and can be repeated for at least the last 20 changes, also in a later run. With nothing to undo it prints `Nothing to undo`.

**Formulas** have numbers, text in double quotes (`""` inside it means one quote), `TRUE` and `FALSE`, cell references, brackets, and these operators, from the strongest: minus sign in front, `^`, `*` and `/`, `+` and `-`, `&` for joining text, and the comparisons `=`, `<>`, `<`, `<=`, `>`, `>=`. Operators of the same strength go from left to right, so `=2^3^2` is 64, and as in other spreadsheets `=-2^2` is 4. Function names may be written in any capitals. A `$` in a reference, as in `$A$1`, `$A1` or `A$1`, keeps that part from moving when the formula is copied. Inserting and deleting rows and columns moves references with or without `$`.

The functions are `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `IF`, `AND`, `OR`, `NOT`, `ROUND`, `ABS`, `LEN`, `UPPER`, `LOWER`, `LEFT`, `RIGHT` and `CONCAT`. They take values and blocks such as `B1:B10`, separated by commas. `SUM`, `AVERAGE`, `MIN`, `MAX` and `COUNT` look only at the numbers in a block and skip text and empty cells. `IF` works out only the branch it needs, and the third part may be left out, which then gives `FALSE`. `ROUND(x, n)` rounds halves away from zero. The number of letters in `LEFT` and `RIGHT` is 1 when it is left out.

An empty cell counts as 0 in arithmetic and as empty text when joined. A number inside text, such as `"12"`, can be used in arithmetic. Comparing two texts ignores capitals.

**Showing values.** Numbers are printed without needless zeros and without calculation noise, so `=0.1+0.2` prints `0.3`; 12 significant digits are enough. True and false are printed as `TRUE` and `FALSE`.

**Errors** are shown as the value of the cell and travel through every formula that uses the cell:

- `#DIV/0!` for a division by zero, and for the average of no numbers
- `#VALUE!` for text where a number is needed
- `#NAME?` for an unknown function or name
- `#REF!` for a reference to a cell that was deleted, or that moved off the sheet when it was copied. The formula then shows `#REF!` in place of that reference.
- `#CYCLE!` for every cell that depends on itself, directly or through others, and for cells that use such a cell
- `#SYNTAX!` for a formula that cannot be read

When a block loses some of its rows or columns to a deletion it shrinks, and it becomes `#REF!` only when all of it is gone. A row inserted inside a block makes the block larger.

For a wrong command, a bad cell name, a file that cannot be read and the like, print a message on standard error, exit with code 1 and leave the sheet as it was. It has to stay quick with a few thousand formulas that depend on each other in a long chain.

Please include tests and a README that explains the commands.
