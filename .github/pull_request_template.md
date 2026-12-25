## Summary

<!-- What changed and why. Link the SPEC section(s). -->

Closes #<issue>

## Verification

- [ ] `bash scripts/dev-check.sh` (audit + nsh check + nsh build + hardened nsh test)
- [ ] New/updated tests cover the acceptance criteria
- [ ] UI changes: light/dark + desktop/phone screenshots inspected; motion inventory updated if needed
- [ ] Security-sensitive changes: verified under hardened `nsh test` or packaged build; no `eval`/`new Function`

```text
<commands + key output / --trace numbers>
```

## Review

- [ ] Reviewer model: `magpie/auto/kimi-k3.2-flash` (reviewer subagent, `open-code-review-delegate` skill)
- [ ] `open-code-review-delegate` findings summary: <findings or "none">
- [ ] High/critical findings resolved: yes/no

## Risks / Notes

<!-- Known limitations, deferred items, follow-up issues. -->
