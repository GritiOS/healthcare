# Onboarding videos

Short captioned screen recordings of each role's daily flow in the demo hospital, for training new users and demos.
Recorded from the real app with synthetic data ([DEMO_ACCOUNTS.md](../DEMO_ACCOUNTS.md)).

| Role | Video | Covers |
|---|---|---|
| Doctor | [doctor.mp4](doctor.mp4) (about 1 minute) | Sign in, My patients, start the visit, vitals, consultation note, diagnosis, prescription, lab order, complete the visit, patient record |

Other roles follow one by one ([DEMO_WALKTHROUGH.md](../DEMO_WALKTHROUGH.md) lists their flows).

## Recording again

After the screens change, record a video again with the demo running (`pnpm local:setup`, then `pnpm local:start`):

```bash
node e2e/onboarding/doctor.mjs
```

It needs ffmpeg for MP4 (`brew install ffmpeg` on macOS); without it the video is saved as WebM. Each run adds one
made-up visit to the demo hospital.
