const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");
const { PDFDocument } = require("pdf-lib");
const { pathToFileURL } = require("url");

let mainWindow;
let activePrintJob = null;
const MICRONS_PER_INCH = 25400;
const PDF_POINTS_PER_INCH = 72;
const SCREEN_PIXELS_PER_INCH = 96;
const MINIMUM_CHROMIUM_PAGE_SIZE_MICRONS = 353;
const PDF_RENDER_TIMEOUT_MS = 15000;
const PDF_RENDER_STABLE_DELAY_MS = 1200;
const PRINT_RETRY_LIMIT = 2;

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

async function createPrintablePdf(sourcePath, outputDir, pageCount) {
  const originalBytes = await fs.readFile(sourcePath);
  const originalPdf = await PDFDocument.load(originalBytes, {
    ignoreEncryption: true,
    updateMetadata: false
  });

  if (originalPdf.getPageCount() === 0) {
    throw new Error("PDF has no pages.");
  }

  const firstPagePdf = await PDFDocument.create();
  const pagesToCopy = Math.min(originalPdf.getPageCount(), pageCount);
  let firstPageBox = null;

  for (let index = 0; index < pagesToCopy; index += 1) {
    const sourcePage = originalPdf.getPage(index);
    const cropBox = getEffectivePageBox(sourcePage);
    const embeddedPage = await firstPagePdf.embedPage(sourcePage, cropBox);
    const newPage = firstPagePdf.addPage([cropBox.width, cropBox.height]);

    newPage.drawPage(embeddedPage, {
      x: 0,
      y: 0,
      width: cropBox.width,
      height: cropBox.height
    });

    if (index === 0) {
      firstPageBox = cropBox;
    }
  }

  const outputBytes = await firstPagePdf.save({
    useObjectStreams: false
  });
  const outputPath = path.join(
    outputDir,
    `${path.parse(sourcePath).name}-page-1.pdf`
  );

  await fs.writeFile(outputPath, outputBytes);

  return {
    outputPath,
    pageSize: pagesToCopy === 1 && firstPageBox
      ? getPrintPageSize(firstPageBox.width, firstPageBox.height)
      : undefined,
    windowSize: firstPageBox
      ? getPreviewWindowSize(firstPageBox.width, firstPageBox.height)
      : undefined,
    landscape: pagesToCopy === 1 && firstPageBox ? firstPageBox.width > firstPageBox.height : false,
    pagesPrinted: pagesToCopy
  };
}

function getEffectivePageBox(page) {
  const mediaBox = page.getMediaBox();
  const cropBox = typeof page.getCropBox === "function" ? page.getCropBox() : mediaBox;
  const activeBox = cropBox?.width > 0 && cropBox?.height > 0 ? cropBox : mediaBox;

  return {
    left: activeBox.x || 0,
    bottom: activeBox.y || 0,
    right: (activeBox.x || 0) + activeBox.width,
    top: (activeBox.y || 0) + activeBox.height,
    width: activeBox.width,
    height: activeBox.height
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
  let lastError;

  for (let attempt = 1; attempt <= PRINT_RETRY_LIMIT; attempt += 1) {
    try {
      await printPdfFileOnce(pdfPath, printerName, printOptions);
      return;
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("Printing failed.");
}

async function printPdfFileOnce(pdfPath, printerName, printOptions = {}) {
  return new Promise((resolve, reject) => {
    const printWindow = new BrowserWindow({
      show: false,
      width: printOptions.windowSize?.width || 800,
      height: printOptions.windowSize?.height || 600,
      webPreferences: {
        plugins: true,
        backgroundThrottling: false
      }
    });
    if (activePrintJob) {
      activePrintJob.window = printWindow;
    }
    let settled = false;

    const finish = (callback) => {
      if (settled) {
        return;
      }

      settled = true;
      cleanup();
      callback();
    };

    const cleanup = () => {
      if (activePrintJob?.window === printWindow) {
        activePrintJob.window = null;
      }

      if (!printWindow.isDestroyed()) {
        printWindow.close();
      }
    };

    printWindow.webContents.once("did-finish-load", async () => {
      try {
        await waitForPdfViewerToSettle(printWindow);

        printWindow.webContents.print(
          {
            silent: true,
            printBackground: true,
            deviceName: printerName || undefined,
            margins: { marginType: "none" },
            landscape: Boolean(printOptions.landscape),
            scaleFactor: 100,
            pageSize: printOptions.pageSize
          },
          (success, failureReason) => {
            if (!success) {
              finish(() => reject(new Error(failureReason || "Printing failed.")));
              return;
            }

            finish(resolve);
          }
        );
      } catch (error) {
        finish(() => reject(error));
      }
    });

    printWindow.webContents.once("did-fail-load", (_event, errorCode, errorDescription) => {
      finish(() => reject(new Error(`Failed to load PDF for printing: ${errorCode} ${errorDescription}`)));
    });

    printWindow.loadURL(pathToFileURL(pdfPath).toString());
  });
}

async function waitForPdfViewerToSettle(printWindow) {
  const startTime = Date.now();

  while (Date.now() - startTime < PDF_RENDER_TIMEOUT_MS) {
    if (printWindow.isDestroyed()) {
      throw new Error("Print window was closed before the PDF finished rendering.");
    }

    const state = await printWindow.webContents.executeJavaScript(
      `(() => {
        const embed = document.querySelector('embed, iframe, object');
        const rect = embed?.getBoundingClientRect?.() || null;
        return {
          readyState: document.readyState,
          hasViewer: Boolean(embed),
          hasSize: Boolean(rect && rect.width > 0 && rect.height > 0)
        };
      })()`,
      true
    );

    if (state.readyState === "complete" && state.hasViewer && state.hasSize) {
      await delay(PDF_RENDER_STABLE_DELAY_MS);
      return;
    }

    await delay(250);
  }

  throw new Error("Timed out while waiting for the PDF viewer to finish rendering.");
}

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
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

ipcMain.handle("cancel-print-job", async () => {
  if (!activePrintJob) {
    return { cancelled: false };
  }

  activePrintJob.cancelled = true;

  if (activePrintJob.window && !activePrintJob.window.isDestroyed()) {
    activePrintJob.window.close();
  }

  return { cancelled: true };
});

ipcMain.handle("print-first-pages", async (_event, payload) => {
  const { folderPath, printerName } = payload;
  const pageCount = Math.max(1, Number.parseInt(payload.pageCount, 10) || 1);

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
  const printJob = {
    cancelled: false,
    window: null
  };
  activePrintJob = printJob;

  try {
    for (const pdfFile of pdfFiles) {
      if (printJob.cancelled) {
        mainWindow.webContents.send("print-progress", {
          currentFile: path.basename(pdfFile),
          printed,
          total: pdfFiles.length,
          cancelled: true
        });
        break;
      }

      try {
        const printablePdf = await createPrintablePdf(pdfFile, tempRoot, pageCount);

        if (printJob.cancelled) {
          break;
        }

        await printPdfFile(printablePdf.outputPath, printerName, {
          pageSize: printablePdf.pageSize,
          windowSize: printablePdf.windowSize,
          landscape: printablePdf.landscape
        });
        printed += 1;

        mainWindow.webContents.send("print-progress", {
          currentFile: path.basename(pdfFile),
          printed,
          total: pdfFiles.length
        });
      } catch (error) {
        if (printJob.cancelled) {
          mainWindow.webContents.send("print-progress", {
            currentFile: path.basename(pdfFile),
            printed,
            total: pdfFiles.length,
            cancelled: true
          });
          break;
        }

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
    activePrintJob = null;
    await fs.rm(tempRoot, { recursive: true, force: true });
  }

  return {
    total: pdfFiles.length,
    printed,
    failed,
    cancelled: printJob.cancelled
  };
});
