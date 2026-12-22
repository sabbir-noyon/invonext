# InvoNext project showcase

This standalone site presents the InvoNext application through approved screenshots from its fictional Whitford Packaging workspace. It has no account or live application services.

## Preview locally

From the repository root with Node.js on PATH, run:

```sh
node showcase/build.mjs
```

Open `showcase/dist/index.html` in a browser. This build uses only Node.js standard modules. It copies the page, its stylesheet, gallery script and icon, and the seven approved images from [the root gallery](../docs/screenshots). The output is ignored by Git.

## Publish on Render

Choose **Static Site** with the native GitLab repository connection.

| Setting           | Value                     |
| ----------------- | ------------------------- |
| Repository        | `sabbir_noyon/invonext`   |
| Branch            | `main`                    |
| Root Directory    | Leave empty               |
| Build Command     | `node showcase/build.mjs` |
| Publish Directory | `showcase/dist`           |
| Auto-Deploy       | On Commit                 |

No environment variables or Node.js service process are required.

## Update content

Edit `showcase/index.html` for copy or captions, or replace an existing PNG in `docs/screenshots` with an approved application capture. Update the image's width, height and alternative text if its dimensions or contents change. Run the local build and open every affected screenshot before publishing. To add a new image, add its filename to the image allowlist in `showcase/build.mjs` as well.

When a genuine walkthrough is ready, add a normal text link named **Watch the walkthrough** to the introduction, beside the existing links in the `hero-actions` group. Use the final Loom share URL and confirm it is available to the intended audience in a signed-out browser before publishing it. A link keeps the showcase free of third-party video embeds.
