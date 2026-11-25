package com.sigma.plus.remote.ui

import com.journeyapps.barcodescanner.CaptureActivity

/**
 * 扫码固定竖屏。
 *
 * 库自带的 CaptureActivity 在合并清单里声明为 `sensorLandscape`，进入扫码会让整屏横过来；
 * 这里用一个子类配合清单里的 `screenOrientation="portrait"` 覆盖，其余行为完全沿用父类。
 */
class PortraitCaptureActivity : CaptureActivity()
