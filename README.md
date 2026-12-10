# Verification Code Auto Fill

## Usage

- `vc` lists recent verification codes. Press Return to fill the selected code.
- `vc_gmail` adds Gmail accounts or renews an existing account's authorization. Once connected, `vc` checks each authorized Gmail inbox alongside SMS and identifies the mailbox on Gmail results. SMS works without Gmail setup.

For Gmail, the workflow looks for verification language before comparing nearby numbers. It skips dates, labeled order and tracking numbers, and messages with equally likely codes.

## Optional Gmail setup

1. Install the `gog` CLI using `brew install gogcli`.
2. Run `vc_gmail` in Alfred and enter the Gmail address. If you need an OAuth client, choose **Open Google Cloud** and create a Personal mode project signed in as that Gmail account. Select **Desktop app**, download the OAuth client JSON, and [enable Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in that project.
3. Run `vc_gmail` again, enter the address, and choose its downloaded JSON. Approve Gmail read-only access in the browser.
4. To add another mailbox, run `vc_gmail` and select **Add a Gmail account…**. Each mailbox needs its own OAuth client when using Google Personal mode.

If access expires for an account, select that address in `vc_gmail` to reauthorize it. Other inboxes and SMS remain available.

## Optional Gmail custom rules

In Alfred Preferences, open **Workflows → Verification Code Auto Fill → Configure Workflow…** and find **Gmail Custom Rules**. Leave it blank to use the built-in detector.

Enter one rule per line in the form `sender@example.com subject|body regex`. For example:

```text
codes@example.com body Reference PIN:\s*([A-Z0-9]{6})
login@example.net subject ^Access token:\s*([0-9]{6})$
```

- Use the sender's full email address. Choose `subject` or `body`, then enter a JavaScript regex without enclosing slashes. The first capture group is the code. Matching is case-sensitive, and line anchors apply to each line.
- One distinct custom match takes priority over the built-in detector. With zero matches, the built-in detector runs. With multiple distinct matches across applicable rules, that email is skipped.
- Blank lines are ignored. Invalid lines are skipped and listed in Alfred's results. Rules apply to recent Gmail messages only.

## Requirements

### 1. Install SQLite

This workflow requires SQLite, a lightweight database engine, to be installed on your MacOS system.

#### Installation Steps for MacOS:

- SQLite usually comes pre-installed on MacOS.
- To check if SQLite is installed, open the Terminal and type `sqlite3 --version`.
- If it's not installed or you need to update it, you can use Homebrew:
  - Install Homebrew by running `/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"` in the Terminal.
  - Then, install SQLite by running `brew install sqlite`.

### 2. Allowing Full Disk Access for Alfred

In MacOS, it is necessary to give Full Disk Access to Alfred to enable it to interact seamlessly with system files and other applications.

#### Steps to Allow Full Disk Access for Alfred:

1. Open "System Preferences" on your Mac.
2. Go to "Security & Privacy".
3. Select the "Privacy" tab.
4. Scroll down and select "Full Disk Access" from the sidebar.
5. Click the lock icon at the bottom left to make changes (you might need to enter your administrator password).
6. Click the '+' button and navigate to Alfred in your Applications folder.
7. Select Alfred and ensure that the checkbox next to it is checked.
8. Close System Preferences and restart Alfred for the changes to take effect.

## Repackage

Update the importable archive after editing the files in `workflow/`.

```sh
zip -j 'Verification Code Auto Fill.alfredworkflow' workflow/info.plist workflow/workflow.js
```
