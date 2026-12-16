# age test vectors

The X25519, header, HMAC, stanza and STREAM vectors from C2SP's CCTV suite (`age/testdata` at
https://github.com/C2SP/CCTV, fetched 2026-11-10), unchanged. They hold `compose/age.ts` to the
age v1 format as other implementations read it (decision HX24). The armored, passphrase and
hybrid vectors are left out, because `compose/age.ts` reads none of those.

Licence: the vectors are offered under the Zero-Clause BSD, CC0 1.0 or Unlicense terms, at the
user's choice; we take them under 0BSD. It allows copying without attribution. They are test data
and never ship.
