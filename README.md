# Nigel Kok: Personal Portfolio

Hi, I'm Nigel, a Cloud Engineering student at Asia Pacific University in Kuala Lumpur. This is my portfolio. It's a 3D Japanese pagoda you walk into, one room per project, running on AWS infrastructure I set up myself.

**Live site:** https://d2t0v93771gi8b.cloudfront.net

![The landing page, with clouds behind my photo and the slider that opens the pagoda](docs/screenshots/landing.jpg)

![Inside a project room: the project card on the back wall](docs/screenshots/room.jpg)

## What this is

You slide the doors open, the clouds part, and you walk under a torii gate while the pagoda builds itself. Each door is a room: about me, my projects, skills, certifications. Contact is a wide shot with the whole pagoda behind it.

I wanted a portfolio that people actually remember. A plain dark template does not do that.

It also has a small CMS (content editor) built in. I can add, edit, reorder and delete rooms, projects and certificates without touching code. There is no server for it. When I press Save, the editor commits `content/content.json` to this repo through the GitHub API, using a token that only lives in my own browser. GitHub Actions then rebuilds and deploys, so the change is live everywhere in about 3 minutes. How it works is in [`docs/PAGODA.md`](./docs/PAGODA.md).

## How it runs on AWS

```mermaid
flowchart LR
    V([Visitor])
    subgraph CICD [GitHub Actions]
        P[Push to master] --> B[Lint and build]
    end
    subgraph AWS ["AWS (all created by Terraform)"]
        CF[CloudFront CDN] -->|Origin Access Control| S3[("S3 bucket (private)")]
        API[API Gateway] --> L[Lambda] --> DB[(DynamoDB)]
        CW[CloudWatch alarm and dashboard] -.watches.-> CF
        CW --> SNS[SNS email alert]
    end
    V -->|HTTPS| CF
    V -->|visitor count| API
    B -->|s3 sync| S3
    B -->|cache invalidation| CF
```

- **Hosting:** the built site sits in a private S3 bucket. Only CloudFront can read it, through Origin Access Control. Nobody can reach the bucket directly.
- **Deploys:** every push to `master` runs GitHub Actions. It installs, lints, builds, uploads to S3 and clears the CloudFront cache. Pull requests get the lint and build check first.
- **Visitor counter:** the contact card calls API Gateway, which runs a Lambda function. The first time a browser visits, it adds 1 to the count in DynamoDB. After that it only reads the count. API Gateway has a speed limit, so nobody can spam it into a bill.
- **Monitoring:** a CloudWatch alarm watches CloudFront's 5xx error rate and emails me through SNS if it goes up.
- **Cost guard:** an AWS Budget emails me if the month's bill is heading over 1 US dollar.
- **Terraform:** everything in the AWS box is in [`terraform/`](./terraform). Nothing was clicked together in the console, so it can be rebuilt or torn down with one command.

The longer reasoning (why S3 and CloudFront instead of Vercel, why the bucket is private) is in [`DEPLOYMENT.md`](./DEPLOYMENT.md).

## What I built it with

- **Next.js** (App Router, static export) and **TypeScript** for the site shell
- **Babylon.js** for the 3D pagoda. Only the parts I use are packed in, which cuts the download from 1.5 MB to about 0.4 MB
- Plain JavaScript for the scene and the CMS ([`public/pagoda/pagoda.js`](./public/pagoda/pagoda.js))
- **AWS:** S3, CloudFront, API Gateway, Lambda, DynamoDB, CloudWatch, SNS
- **Terraform** and **GitHub Actions**

## Running it locally

```bash
npm ci
npm run dev
```

Then open http://localhost:3000.

`npm run build` makes the static site in `out/`. Both commands first run two small scripts. `scripts/content-to-js.mjs` turns `content/content.json` (if there is one) into the content the site loads. `scripts/build-pagoda.mjs` packs the 3D scripts into small files. After editing `pagoda.js`, `gfx.js` or anything in `engine/`, stop `npm run dev` and start it again.

## How it loads fast

The finished HTML already holds the start page: my name, the photo and the clouds. A phone needs about 75 KB before all of that is on screen. The 3D downloads and prepares behind the clouds, then takes over with the same picture. A button in the corner switches between sunset and a night with a crescent moon, and the choice is remembered. The scene also picks a quality level from the visitor's graphics chip and lowers it if frames take too long.

## Project structure

```
app/                    layout, home page, 404, robots.txt, sitemap
components/Pagoda.tsx   writes the start page into the HTML and starts the 3D
engine/                 the parts of Babylon.js in use, and the instant start page
public/pagoda/          the 3D scene, the CMS and the built-in pictures
content/                content.json exported from the CMS (optional)
scripts/                turns content.json into page content, packs the 3D scripts
terraform/              all the AWS infrastructure, plus the Lambda code
.github/workflows/      CI (lint and build) and the deploy to AWS
docs/                   how the pagoda and CMS work, screenshots
```

There is also an auto-generated code map on [GitDiagram](https://gitdiagram.com/naijeruluvmatcha/web-portfolio) if you want to see how the files connect.

## What's not done yet

- The deploy still uses AWS access keys stored as GitHub secrets. Moving to OIDC, so there are no long-lived keys at all, is next.
- The site is on the default CloudFront address. A custom domain is planned.
- Sounds are being reworked. The mute button is ready for them.

## Older planning docs

[`REQUIREMENTS.md`](./REQUIREMENTS.md) and [`DESIGN-SYSTEM.md`](./DESIGN-SYSTEM.md) are from the first version of this portfolio, before the pagoda. I kept them to show how the project was planned.
