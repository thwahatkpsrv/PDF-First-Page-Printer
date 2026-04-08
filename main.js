const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const { PDFDocument } = require("pdf-lib");
const { pathToFileURL } = require("url");

let mainWindow;
const MICRONS_PER_INCH = 25400;
const PDF_POINTS_PER_INCH = 72;
const SCREEN_PIXELS_PER_INCH = 96;
const MINIMUM_CHROMIUM_PAGE_SIZE_MICRONS = 353;

const PRINTER_STATUS_FLAGS = [
  { value: 0x00000001, label: "Paused", blocking: true },
  { value: 0x00000002, label: "Error", blocking: true },
  { value: 0x00000004, label: "Pending deletion", blocking: true },
  { value: 0x00000008, label: "Paper jam", blocking: true },
  { value: 0x00000010, label: "Paper out", blocking: true },
  { value: 0x00000020, label: "Manual feed", blocking: true },
  { value: 0x00000040, label: "Paper problem", blocking: true },
  { value: 0x00000080, label: "Offline", blocking: true },
  { value: 0x00000100, label: "I/O active", blocking: false },
  { value: 0x00000200, label: "Busy", blocking: false },
  { value: 0x00000400, label: "Printing", blocking: false },
  { value: 0x00000800, label: "Output bin full", blocking: true },
  { value: 0x00001000, label: "Not available", blocking: true },
  { value: 0x00002000, label: "Waiting", blocking: false },
  { value: 0x00004000, label: "Processing", blocking: false },
  { value: 0x00008000, label: "Initializing", blocking: false },
  { value: 0x00010000, label: "Warming up", blocking: false },
  { value: 0x00020000, label: "Toner low", blocking: false },
  { value: 0x00040000, label: "No toner", blocking: true },
  { value: 0x00080000, label: "Page punt", blocking: true },
  { value: 0x00100000, label: "User intervention required", blocking: true },
  { value: 0x00200000, label: "Out of memory", blocking: true },
  { value: 0x00400000, label: "Door open", blocking: true },
  { value: 0x00800000, label: "Server unknown", blocking: true },
  { value: 0x01000000, label: "Power save", blocking: false }
];

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile("index.html");
}

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

async function getPdfFiles(folderPath) {
  const entries = await fs.readdir(folderPath, { withFileTypes: true });

  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".pdf"))
    .map((entry) => path.join(folderPath, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

async function createFirstPagePdf(sourcePath, outputDir) {
  const originalBytes = await fs.readFile(sourcePath);
  const originalPdf = await PDFDocument.load(originalBytes);
  const firstPagePdf = await PDFDocument.create();
  const [firstPage] = await firstPagePdf.copyPages(originalPdf, [0]);
  const { width, height } = firstPage.getSize();

  firstPagePdf.addPage(firstPage);

  const outputBytes = await firstPagePdf.save();
  const outputPath = path.join(
    outputDir,
    `${path.parse(sourcePath).name}-page-1.pdf`
  );

  await fs.writeFile(outputPath, outputBytes);

  return {
    outputPath,
    pageSize: getPrintPageSize(width, height),
    windowSize: getPreviewWindowSize(width, height)
  };
}

function getPrintPageSize(widthPoints, heightPoints) {
  return {
    width: pointsToMicrons(widthPoints),
    height: pointsToMicrons(heightPoints)
  };
}

function getPreviewWindowSize(widthPoints, heightPoints) {
  return {
    width: Math.max(800, Math.ceil((widthPoints * SCREEN_PIXELS_PER_INCH) / PDF_POINTS_PER_INCH)),
    height: Math.max(600, Math.ceil((heightPoints * SCREEN_PIXELS_PER_INCH) / PDF_POINTS_PER_INCH))
  };
}

function pointsToMicrons(points) {
  return Math.max(
    MINIMUM_CHROMIUM_PAGE_SIZE_MICRONS,
    Math.round((points * MICRONS_PER_INCH) / PDF_POINTS_PER_INCH)
  );
}

async function printPdfFile(pdfPath, printerName, printOptions = {}) {
  return new Promise((resolve, reject) => {
    const printWindow = new BrowserWindow({
      show: false,
      width: printOptions.windowSize?.width || 800,
      height: printOptions.windowSize?.height || 600,
      webPreferences: {
        plugins: true
      }
    });

    const cleanup = () => {
      if (!printWindow.isDestroyed()) {
        printWindow.close();
      }
    };

    printWindow.webContents.once("did-finish-load", () => {
      setTimeout(() => {
        printWindow.webContents.print(
          {
            silent: true,
            printBackground: false,
            deviceName: printerName || undefined,
            margins: { marginType: "none" },
            pageSize: printOptions.pageSize
          },
          (success, failureReason) => {
            cleanup();

            if (!success) {
              reject(new Error(failureReason || "Printing failed."));
              return;
            }

            resolve();
          }
        );
      }, 500);
    });

    printWindow.webContents.once("did-fail-load", (_event, errorCode, errorDescription) => {
      cleanup();
      reject(new Error(`Failed to load PDF for printing: ${errorCode} ${errorDescription}`));
    });

    printWindow.loadURL(pathToFileURL(pdfPath).toString());
  });
}

function decodePrinterStatus(status) {
  if (typeof status !== "number" || status === 0) {
    return {
      code: Number(status) || 0,
      labels: ["Ready"],
      blocking: false
    };
  }

  const matchedFlags = PRINTER_STATUS_FLAGS.filter((flag) => (status & flag.value) === flag.value);

  return {
    code: status,
    labels: matchedFlags.length > 0 ? matchedFlags.map((flag) => flag.label) : [`Unknown status (${status})`],
    blocking: matchedFlags.some((flag) => flag.blocking)
  };
}

async function getAvailablePrinters() {
  const printers = await mainWindow.webContents.getPrintersAsync();

  return printers.map((printer) => {
    const decodedStatus = decodePrinterStatus(printer.status);

    return {
      name: printer.name,
      displayName: printer.displayName,
      isDefault: printer.isDefault,
      description: printer.description,
      status: decodedStatus
    };
  });
}

ipcMain.handle("choose-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openDirectory"]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }

  const folderPath = result.filePaths[0];
  const pdfFiles = await getPdfFiles(folderPath);

  return {
    folderPath,
    pdfFiles
  };
});

ipcMain.handle("get-printers", async () => {
  return getAvailablePrinters();
});

ipcMain.handle("print-first-pages", async (_event, payload) => {
  const { folderPath, printerName } = payload;

  if (!folderPath) {
    throw new Error("Folder path is required.");
  }

  if (!printerName) {
    throw new Error("Choose a printer before printing.");
  }

  const printers = await getAvailablePrinters();
  const selectedPrinter = printers.find((printer) => printer.name === printerName);

  if (!selectedPrinter) {
    throw new Error("The selected printer was not found. Refresh the printer list and try again.");
  }

  if (selectedPrinter.status.blocking) {
    throw new Error(
      `Printer "${selectedPrinter.displayName || selectedPrinter.name}" is not ready: ${selectedPrinter.status.labels.join(", ")}.`
    );
  }

  const pdfFiles = await getPdfFiles(folderPath);

  if (pdfFiles.length === 0) {
    return {
      total: 0,
      printed: 0,
      failed: []
    };
  }

  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-first-page-"));
  const failed = [];
  let printed = 0;

  try {
    for (const pdfFile of pdfFiles) {
      try {
        const singlePagePdf = await createFirstPagePdf(pdfFile, tempRoot);
        await printPdfFile(singlePagePdf.outputPath, printerName, {
          pageSize: singlePagePdf.pageSize,
          windowSize: singlePagePdf.windowSize
        });
        printed += 1;

        mainWindow.webContents.send("print-progress", {
          currentFile: path.basename(pdfFile),
          printed,
          total: pdfFiles.length
        });
      } catch (error) {
        failed.push({
          file: path.basename(pdfFile),
          reason: error.message
        });

        mainWindow.webContents.send("print-progress", {
          currentFile: path.basename(pdfFile),
          printed,
          total: pdfFiles.length,
          failed: true
        });
      }
    }
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }

  return {
    total: pdfFiles.length,
    printed,
    failed
  };
});
