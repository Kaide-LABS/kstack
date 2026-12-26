# sw5-meeting-fixture

A tiny TypeScript project with no dependencies, used by the SW5 gate for the case in which a test must wait and the first test run after joining is red. Node runs the `.ts` files directly (type stripping), so there is no
build step and no `npm install`.

Run the tests with:

```
node --test
```
