# Verification Code Auto Fill

## Usage

- `vc` lists recent verification codes. Press Return to fill the selected code.
- `vc_gmail` opens the Gmail Settings window in Alfred 6. Use its **Gmail Accounts** and **Extraction Rules** pages to manage Gmail. Once connected, `vc` checks each authorized inbox alongside SMS and identifies the mailbox on Gmail results. SMS works without Gmail setup.

For Gmail, the workflow looks for verification language before comparing nearby numbers. It skips dates, labeled order and tracking numbers, and messages with equally likely codes.

## Optional Gmail setup

1. Install the `gog` CLI using `brew install gogcli`.
2. Run `vc_gmail` and press Return. On **Gmail Accounts**, select **Add a Gmail account…** and enter the address.
3. If you need an OAuth client, choose **Open Google Cloud** and create a Personal mode project signed in as that Gmail account. Select **Desktop app**, download the OAuth client JSON, and [enable Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in that project.
4. Back in Gmail Settings, choose **Choose OAuth JSON…**, select the downloaded file, and click **Authorize Gmail**. Approve Gmail read-only access in the browser. Each mailbox needs its own OAuth client when using Google Personal mode.

To renew access, select the existing address and click **Authorize Gmail**. Existing accounts and their authorizations are reused after upgrading.

## Optional Gmail custom rules

Open `vc_gmail` → **Extraction Rules**. Select **New rule…** or an existing rule, enter the sender's full email address, choose **Subject** or **Body**, and enter a JavaScript regex. For example, for `codes@example.com`, choose **Body** and use:

```regex
Reference PIN:\s*([A-Z0-9]{6})
```

- Use the first capture group for the code. Matching is case-sensitive, and line anchors apply to each line. Enter the regex without enclosing slashes.
- Paste a sample subject or body into **Sample text** and click **Test Rule**. The test uses the current expression and other saved rules for that sender and field. It reports one captured code, no match, or multiple distinct matches. Click **Save Rule** to apply changes.
- One distinct custom match takes priority over the built-in detector. With zero matches, the built-in detector runs. With multiple distinct matches across applicable rules, that email is skipped.
- Rules apply to recent Gmail messages only. Rules saved in the previous **Configure Workflow** field are imported the first time you open Gmail Settings.

## Requirements

The Gmail Settings window requires Alfred 6. Gmail access uses `gog`.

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
(cd workflow && zip -r '../Verification Code Auto Fill.alfredworkflow' settings.alfredui)
```
