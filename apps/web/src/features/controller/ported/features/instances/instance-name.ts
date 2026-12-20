type NamedCatalogItem = { id: string; name?: string };

const maxDisplayNameLength = 80;

export function defaultInstanceName(
  image: NamedCatalogItem,
  resource: NamedCatalogItem,
) {
  const imageName = image.name?.trim() || image.id;
  const resourceName = resource.name?.trim() || resource.id;
  return Array.from(`${imageName}-${resourceName}`)
    .slice(0, maxDisplayNameLength)
    .join("");
}
