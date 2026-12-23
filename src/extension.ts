import * as vscode from 'vscode';
import { TransEditorPanel } from './panel';

export function activate(context: vscode.ExtensionContext): void {
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.text = '$(globe) TransEditor';
  statusBar.tooltip = '打开 TransEditor 翻译面板';
  statusBar.command = 'transeditor.open';
  statusBar.show();

  context.subscriptions.push(
    statusBar,
    vscode.commands.registerCommand('transeditor.open', () => {
      TransEditorPanel.open(context);
    }),
    vscode.commands.registerCommand('transeditor.sendSelection', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        void vscode.window.showWarningMessage('TransEditor: 请先选中要翻译的文本。');
        return;
      }
      TransEditorPanel.open(context, editor.document.getText(editor.selection));
    }),
    vscode.commands.registerCommand('transeditor.setLlmApiKey', () => TransEditorPanel.promptApiKey(context)),
  );
}
