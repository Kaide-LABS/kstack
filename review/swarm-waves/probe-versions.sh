#!/bin/bash
# Resume after a cancel and after a kill, with each pair of versions. bash probe-versions.sh <new checkout> <main checkout>
N=$1; O=$2; H=$(dirname "$(realpath "$0")")
mk() { D=$(mktemp -d); mkdir $D/repo; cd $D/repo; git init -q -b main; git config user.email t@example.invalid; git config user.name t; for f in baby_prd.md context.md PHASE_1_SPEC.md; do echo $f > $f; done; git add -A; git commit -qm base; echo $D/repo; }
one() { R=$(mk); { echo "--- $1: first $2, then $4"; node $H/stage.ts $3 $R $2 2>&1 | tail -1; node $H/stage.ts $5 $R resume 2>&1 | tail -1
 [ -n "$6" ] && { echo "then again with $6:"; node $H/stage.ts $7 $R resume 2>&1 | tail -1; }; } > $R/../log 2>&1; cat $R/../log; rm -rf $(dirname $R); }
one "new then new" cancel $N "new" $N & one "new then new" kill $N "new" $N &
wait
one "new then OLD" cancel $N "main (older)" $O "new" $N & one "new then OLD" kill $N "main (older)" $O "new" $N &
wait
one "OLD then new" cancel $O "new" $N & one "OLD then new" kill $O "new" $N &
wait
