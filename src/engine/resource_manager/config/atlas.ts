

export const Atlas = {
    width: 2048,
    height: 2048,
    slotSize: 16,
    padding: 8,
    slotsPerAxis: 128,
    mipLevels: 4,
    maxLayers: 64,

    // Returns the maximum size of the atlas in bytes, considering the number of layers and RGBA format.
    get maxSize() {
        return this.width * this.height * 4 * this.maxLayers;
    },

    // Returns the initial size of the atlas in bytes, considering 1 layer and RGBA format.
    get initialSize() {
        return this.width * this.height * 1 * 4; // 1 layer, RGBA
    }
}