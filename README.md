# PDF First Page Printer

This Electron app scans a selected folder, finds all `.pdf` files, creates a temporary one-page copy of each PDF, and prints only page 1.

## How to run

1. Install dependencies:
   `C:\Program Files\nodejs\npm.cmd install`
2. Start the app:
   `C:\Program Files\nodejs\npm.cmd start`

## How it works

- Click **Choose PDF Folder**
- Select the folder that contains your 700 PDFs
- Choose your printer
- Click **Print First Pages**

The app will process every PDF in that folder and print only the first page of each file.

## How to create an EXE to send to others

1. Install the new build dependency:
   `C:\Program Files\nodejs\node.exe C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js install`
2. Build the Windows app:
   `C:\Program Files\nodejs\node.exe C:\Program Files\nodejs\node_modules\npm\bin\npm-cli.js run dist`
3. After build finishes, open the `dist` folder.
4. Send the generated portable `.exe` file to other users.

This portable EXE can be copied to another Windows PC and opened directly without installing Node.js.

## Notes

- The app only checks the selected folder, not subfolders.
- If a PDF is damaged or cannot be printed, it will appear in **Failed Prints**.
- A print dialog may appear for each file because Electron printing behavior depends on your printer driver and OS.
