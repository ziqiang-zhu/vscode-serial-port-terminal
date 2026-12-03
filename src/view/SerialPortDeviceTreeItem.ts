import * as vscode from 'vscode';
import { SerialPortDeviceInterface } from '../SerialPortDeviceDetector/SerialPortDeviceInterface';
import { SerialConfig, formatSerialConfigDetails, formatSerialConfigSummary } from '../SerialPortConfig/SerialPortQuickConfig';

export class SerialPortDeviceTreeItem extends vscode.TreeItem {
  constructor(public readonly device: SerialPortDeviceInterface) {
    super(device.path, vscode.TreeItemCollapsibleState.None);
    this.description = this.baseDescription;
    this.tooltip = this.baseTooltip();
    this.syncStatusAppearance();
  }

  public syncConnectionConfig(config: SerialConfig | undefined): void {
    this.description = config
      ? `${this.baseDescription} · ${formatSerialConfigSummary(config)}`
      : this.baseDescription;
    this.tooltip = config
      ? `${this.baseTooltip()}\n${formatSerialConfigDetails(config)}`
      : this.baseTooltip();
  }

  // 会话端口无可识别厂商时以「Session port」标注来源，其余按 Unknown 为空标记原则。
  private get baseDescription(): string {
    if (this.device.manufacturerName !== undefined) {
      return this.device.manufacturerName;
    }
    return this.device.sessionTarget !== undefined ? vscode.l10n.t('Session port') : this.device.manufacturer;
  }

  private baseTooltip(): string {
    const base = vscode.l10n.t(
      'Path: {0}\nVendorID: {1}\nProductID: {2}\nSerialNumber: {3}\nManufacturer: {4}',
      this.device.path,
      this.device.vendorId,
      this.device.productId,
      this.device.serialNumber,
      this.device.manufacturer
    );
    return this.device.sessionTarget === undefined
      ? base
      : `${base}\n${vscode.l10n.t('Mapping target: {0}', this.device.sessionTarget)}`;
  }

  public syncStatusAppearance(): void {
    switch (this.device.status) {
      case 'connected':
        this.contextValue = 'serialPortDevice.connected';
        this.iconPath = new vscode.ThemeIcon('vm-connect');
        break;
      case 'connecting':
        this.contextValue = 'serialPortDevice.connecting';
        this.iconPath = new vscode.ThemeIcon('loading~spin');
        break;
      default:
        this.contextValue = 'serialPortDevice.disconnected';
        this.iconPath = new vscode.ThemeIcon('vm-outline');
        break;
    }
  }
}
