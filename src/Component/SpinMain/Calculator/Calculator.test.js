import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import axios from "axios";
import Calculator from "./Calculator";

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn(() => Promise.resolve({ data: {} })) },
}));

const EMAIL = "participant@example.com";

beforeEach(() => {
  localStorage.clear();
  window.alert = jest.fn();
  axios.post.mockClear();
});

test("offsetting submits the activity inputs, not a browser computed award", async () => {
  localStorage.setItem("email", EMAIL);
  localStorage.setItem("spinValue", "250");
  localStorage.setItem("offSetValue", "6.96");

  render(
    <MemoryRouter>
      <Calculator />
    </MemoryRouter>
  );
  const [familyMembers, petrolLitres] = screen.getAllByRole("spinbutton");
  fireEvent.change(familyMembers, { target: { value: "2" } });
  fireEvent.change(petrolLitres, { target: { value: "100" } });

  fireEvent.click(
    screen.getByRole("button", { name: /Offset your emissions/i })
  );

  await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
  const [url, body] = axios.post.mock.calls[0];
  expect(url).toMatch(/\/offSet$/);
  expect(body).toEqual({
    businessEmail: EMAIL,
    familyMembers: 2,
    transportation: {
      petrolLitres: 100,
      dieselLitres: 0,
      autoLpgKg: 0,
      taxiKm: 0,
      localBusKm: 0,
      autorickshawKm: 0,
      localTrainKm: 0,
    },
    domestic: { lpgCylinders: 0, cngCubicMetres: 0, electricityKwh: 0 },
  });
});
