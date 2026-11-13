const Product = require("../models/product");

// GET all products
exports.getAllProducts = async (req, res) => {
  try {
    const products = await Product.findAll({ order: [["id", "DESC"]] });
    res.json(products);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch products" });
  }
};



// GET one product by ID
exports.getProductById = async (req, res) => {
  try {
    const product = await Product.findByPk(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json(product);
  } catch (error) {
    res.status(500).json({ error: "Error fetching product" });
  }
};

// CREATE new product
exports.createProduct = async (req, res) => {
  try {
    const product = await Product.create(req.body);
    res.status(201).json(product);
  } catch (error) {
    res
      .status(400)
      .json({ error: "Failed to create product", details: error.message });
  }
};

// UPDATE product by ID
exports.updateProduct = async (req, res) => {
  try {
    const product = await Product.findByPk(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });

    await product.update(req.body);
    res.json(product);
  } catch (error) {
    res
      .status(400)
      .json({ error: "Failed to update product", details: error.message });
  }
};

// DELETE product by ID
exports.deleteProduct = async (req, res) => {
  try {
    const product = await Product.findByPk(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });

    await product.destroy();
    res.json({ message: "Product deleted successfully" });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete product" });
  }
};

//LISTA PUBLICA DE PRODUCTOS
exports.getPublicProducts = async (req, res) => {
  try {
    const products = await Product.findAll({
      where: { status: true },
      order: [["id", "DESC"]],
    });
    res.json(products);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch active products" });
  }
};


exports.getPublicProductsJLO = async (req, res) => {
  try {
    console.log("GET /public-products-jlo ejecutado");

    const products = await Product.findAll({
      where: {
        type: 7
      },
      order: [["id", "DESC"]]
    });

    console.log(
      "Productos JL Originals encontrados:",
      products.length
    );

    return res.status(200).json(products);

  } catch (error) {
    console.error("ERROR GET PRODUCTS JLO:", {
      name: error.name,
      message: error.message,
      original: error.original?.message,
      sql: error.sql
    });

    return res.status(500).json({
      error: "Error al obtener productos JL Originals"
    });
  }
};
