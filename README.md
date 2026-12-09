# inj-volume-scan

i got tired of seeing Injective volume numbers quoted with nobody asking who is actually trading, so i scanned the chain myself

this pulls the last 24 hours of trades from Injective's public indexer and groups them by wallet. no login, no api key. everything it uses is public

## what came out (dec 9, 2026)

the chain showed $50.5M of perps volume in 24 hours and about $824K of open interest

nine wallets were sitting on top of the trade list, each with almost exactly the same share of maker volume, 9 to 12 percent. together around 95% of it. the same nine were the top takers too

98% of their volume was against each other. one of the nine sells, another one buys

they showed up in waves. first one early november, four more on november 9, two at the end of november, two on december 5

take the nine out and the chain does about $1M a day of real volume. biggest real market is INJ spot, around $100K a day

full numbers from that run are in scan-results-2026-12-09.json

## run it

you need node 18 or newer. if you do not have it, grab the LTS installer from nodejs.org and click through it. that is a one time thing

no git needed. open powershell and paste this one line. it downloads the code, unzips it, installs what it needs and runs the scan:

```
Invoke-WebRequest https://github.com/ikilz80/inj-volume-scan/archive/refs/heads/main.zip -OutFile scan.zip; Expand-Archive scan.zip -DestinationPath . -Force; cd inj-volume-scan-main; npm install; node scan.mjs
```

want a fresh run later? same line again, it overwrites the old copy. or if the folder is still there:

```
cd inj-volume-scan-main; node scan.mjs
```

if you do have git, this works too:

```
git clone https://github.com/ikilz80/inj-volume-scan && cd inj-volume-scan && npm install && node scan.mjs
```

takes about two minutes. prints a summary and saves scan-results-<date>.json next to it

## how it works

every trade on Injective is public through the indexer api, the same backend the explorers and Helix read from

the scan pages through the trades of every market, about 500 of them, 50 records at a time. use 50, not 100. with 100 this indexer hands you a frozen page. took me a while to figure that one out

each trade record carries the maker and taker subaccount, and the wallet address comes straight out of the subaccount. so every trade lands on a wallet

group by wallet, add it up on both sides. a wallet counts as fleet here if it holds 5% or more of maker volume

fleet vs fleet is the volume where one of those wallets is on both sides of the same trade. organic is everything with none of them on either side

the first seen dates come from walking each wallet's trade history back until it runs dry

## the honest limits

sampling per market stops at 3000 records, so on the biggest markets the total is a floor, not the full count. shares are shares of what got measured

the 5% line is just my line. if somebody splits into 20 wallets at 4% each, this will not catch them as a group. you would still see it in the output though, a long list of wallets with weirdly equal shares

equal shares and trading with yourself are a strong sign the wallets move together. the scan does not tell you who runs them or why. that part is on you
