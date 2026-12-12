# firmware
Compatible GitHub Release firmware offers and installation confirmation in Updates.

- `firmware.jsx` — Compatible GitHub Release firmware offers and installation confirmation in Updates.

Related documentation [device](device-documentation.md).

[Local navigation](pages-documentation.md)

The app installs the offered compatible release through installFirmwareUpdate(version). Updates has no local firmware-file selector; confirmation, transport guidance and progress remain part of the release installation flow.

Firmware installation is disabled while an App update is preparing or restarting, preventing competing installation actions.
