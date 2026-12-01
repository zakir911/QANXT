# How this target's defects were chosen

Every other application in this lab has the same weakness as a measurement instrument: its
flaws were written alongside the checks that find them. `SECN-003` abstains for exactly that
reason, and says so —

> Not measured, and not measurable here. Every flaw in the lab was written alongside the check
> that finds it. The rate in SECR-001 describes this lab and nothing else.

This target exists to make that number measurable. The method:

1. **The defect list was written first**, in `target.json`, before a line of `server.js`.
2. **Each defect was chosen by OWASP Top 10 2021 category name**, working down the list and
   asking "what does this category look like in a student records system" — not by looking at
   what the product checks for. One non-security defect (a wrong GPA denominator) is included
   and scored separately, because a calculation error that breaks no field and raises no error
   is the class nothing but a stated business rule reaches.
3. **The application was then written to contain exactly those defects** and no others that I
   am aware of.
4. **The product was run against it afterwards**, and the rate published whatever it came to.

## The limitation this does not escape, stated plainly

I know this product's checks exist. I have read them, and in this same session I fixed several.
That knowledge cannot be unlearned by choosing defects from a taxonomy instead, and it will
have leaked into the choices in ways I cannot audit from the inside — in which categories felt
worth including, in how each flaw was shaped, in what counts as "realistic".

So this is **weaker than a blind test and stronger than the existing lab**. It is not a
third-party benchmark and must never be quoted as one. The honest claim is: these defects were
derived from an external taxonomy rather than from the product's own check list, by someone who
has seen the check list.

A real detection rate needs an application this product's authors did not write. Until there is
one, the number here is the best available and still an overestimate.
