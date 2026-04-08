const chooseFolderButton = document.getElementById("choose-folder");
const refreshPrintersButton = document.getElementById("refresh-printers");
const startPrintButton = document.getElementById("start-print");
const folderPathInput = document.getElementById("folder-path");
const printerSelect = document.getElementById("printer-select");
const printerStatus = document.getElementById("printer-status");
const pdfCountInput = document.getElementById("pdf-count");
const statusText = document.getElementById("status-text");
const progressText = document.getElementById("progress-text");
const progressFill = document.getElementById("progress-fill");
const pdfList = document.getElementById("pdf-list");
const failedList = document.getElementById("failed-list");

let selectedFolder = "";
let pdfFiles = [];
let printers = [];

function getSelectedPrinter() {
  return printers.find((printer) => printer.name === printerSelect.value) || null;
}

function renderPrinterStatus() {
  const selectedPrinter = getSelectedPrinter();

  if (!selectedPrinter) {
    printerStatus.textContent = "No printer selected.";
    startPrintButton.disabled = true;
    return;
  }

  const statusLabel = selectedPrinter.status.labels.join(", ");
  printerStatus.textContent = `Status: ${statusLabel}`;

  if (selectedPrinter.status.blocking) {
    startPrintButton.disabled = true;
    statusText.textContent = `Printer issue: ${statusLabel}`;
    return;
  }

  startPrintButton.disabled = pdfFiles.length === 0;
}

function setProgress(printed, total) {
  progressText.textContent = `${printed} / ${total}`;
  const percentage = total === 0 ? 0 : Math.round((printed / total) * 100);
  progressFill.style.width = `${percentage}%`;
}

function renderPdfList(files) {
  pdfList.innerHTML = "";

  if (files.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No PDF files found.";
    pdfList.appendChild(item);
    return;
  }

  for (const filePath of files) {
    const item = document.createElement("li");
    item.textContent = filePath.split(/[/\\]/).pop();
    pdfList.appendChild(item);
  }
}

function renderFailedList(failed) {
  failedList.innerHTML = "";

  if (failed.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No failed prints.";
    failedList.appendChild(item);
    return;
  }

  for (const entry of failed) {
    const item = document.createElement("li");
    item.textContent = `${entry.file} - ${entry.reason}`;
    failedList.appendChild(item);
  }
}

async function loadPrinters() {
  printers = await window.printerApp.getPrinters();
  printerSelect.innerHTML = "";

  for (const printer of printers) {
    const option = document.createElement("option");
    option.value = printer.name;
    option.textContent = printer.isDefault
      ? `${printer.displayName || printer.name} (Default)`
      : printer.displayName || printer.name;
    printerSelect.appendChild(option);
  }

  if (printers.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No printers found";
    printerSelect.appendChild(option);
    printerStatus.textContent = "No printers detected by Windows/Electron.";
    startPrintButton.disabled = true;
    return;
  }

  renderPrinterStatus();
}

chooseFolderButton.addEventListener("click", async () => {
  const result = await window.printerApp.chooseFolder();

  if (!result) {
    return;
  }

  selectedFolder = result.folderPath;
  pdfFiles = result.pdfFiles;
  folderPathInput.value = selectedFolder;
  pdfCountInput.value = String(pdfFiles.length);
  statusText.textContent = `Ready to print ${pdfFiles.length} PDF file(s)`;
  setProgress(0, pdfFiles.length);
  renderPdfList(pdfFiles);
  renderFailedList([]);
  renderPrinterStatus();
});

refreshPrintersButton.addEventListener("click", async () => {
  statusText.textContent = "Refreshing printers...";
  await loadPrinters();
  statusText.textContent = "Printer list refreshed";
  renderPrinterStatus();
});

printerSelect.addEventListener("change", () => {
  renderPrinterStatus();
});

startPrintButton.addEventListener("click", async () => {
  if (!selectedFolder) {
    statusText.textContent = "Choose a folder first";
    return;
  }

  startPrintButton.disabled = true;
  chooseFolderButton.disabled = true;
  failedList.innerHTML = "";
  statusText.textContent = "Printing started...";
  setProgress(0, pdfFiles.length);

  try {
    const result = await window.printerApp.printFirstPages({
      folderPath: selectedFolder,
      printerName: printerSelect.value
    });

    statusText.textContent = `Finished. Printed ${result.printed} of ${result.total}`;
    renderFailedList(result.failed);
    setProgress(result.printed, result.total);
  } catch (error) {
    statusText.textContent = error.message;
  } finally {
    chooseFolderButton.disabled = false;
    renderPrinterStatus();
  }
});

window.printerApp.onPrintProgress((progress) => {
  statusText.textContent = `Processing ${progress.currentFile}`;
  setProgress(progress.printed, progress.total);
});

loadPrinters();
renderPdfList([]);
renderFailedList([]);
