#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
id=$(op environment get scam-shield --format=json </dev/null | node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")||"{}").id||""')
if [[ -z "$id" ]]; then
  echo "Unlock 1Password and enable Settings → Developer → Integrate with 1Password CLI."
  exit 1
fi
exec op run --environment "$id" -- node --input-type=module -e '
  import {buildApp} from "./src/server.js";
  const app=await buildApp({quiet:true});
  await app.listen({host:"127.0.0.1",port:3010});
  console.log("Open http://localhost:" + app.server.address().port);
'
