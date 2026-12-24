include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-pcat-modem
PKG_VERSION:=1.1.0
PKG_RELEASE:=1
PKG_LICENSE:=GPL-2.0-only

LUCI_TITLE:=LuCI support for 5G Modem, Global Bands, Network Scan, Cell Lock, IMEI, SMS and eSIM (lpac)
LUCI_DEPENDS:=+luci-base +lpac
LUCI_PKGARCH:=$(ARCH_PACKAGES)

define Package/luci-app-pcat-modem/conffiles
/etc/config/pcat_modem
/etc/pcat-modem-imeis.txt
endef

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
