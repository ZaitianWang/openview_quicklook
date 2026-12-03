# Openreview 👀 Quicklook

![logo](logo.png)

A browser extension to quickly get the summary information (💯💯💯rating/score and decision) of submissions on Openreview.

![screenshot](assets/screenshot.png)

Extension available:

[![Chrome](assets/chrome.png "Chrome")](https://chrome.google.com/webstore/detail/openreview-quicklook/efoabjckcjahofacmgekfhjadpjlmcap?hl=en&authuser=0)
[![Edge](assets/edge.png "Edge")](https://microsoftedge.microsoft.com/addons/detail/openreview-quicklook/filopbleifodbgnhaelacfmddhookhka)

**Tampermonkey**

1. Install the Tampermonkey browser extension.
2. Open the Tampermonkey dashboard, go to **Utilities**, and import [openreview-quicklook.user.js](./openreview-quicklook.user.js).
3. Enable the **OpenReview Quicklook** script on the dashboard.
4. Open the browser's extension settings for Tampermonkey and enable **Allow User Scripts** (or **允许运行用户脚本**).
5. Open an OpenReview forum page.

The user script supports ARR decimal assessments, review averages, decisions, and links back to each review.

----

**Features**
- [x] Quickly get the information (score and decision) of submissions on Openreview.
- [x] Click on the rating to jump to the location of its corresponding comments.
- [x] Automatically display on a submission page on Openreview.
- [x] Support most conference/journal (e.g., NeurIPS, ICLR, ACL ARR, etc) submissions collected on Openreview.
